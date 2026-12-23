import hashlib
import importlib.util
import io
import json
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).parents[2] / 'templates/plugin-pr-builds/publish_pr_build.py'
spec = importlib.util.spec_from_file_location('publish_pr_build', SCRIPT)
template = importlib.util.module_from_spec(spec)
spec.loader.exec_module(template)

REPOSITORY = 'Owner/Plugin'
SHA1, SHA2 = 'a' * 40, 'b' * 40


def make_zip(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w') as archive:
        for name, content in files:
            archive.writestr(name, content)
    return output.getvalue()


def plugin_zip(pr, sha, name='Test Plugin', version=None, flags=(), extra=()):
    version = version or f'1.2.3-dev.pr{pr}.g{sha[:7]}'
    return make_zip([
        ('Test/plugin.json', json.dumps({'name': name, 'author': 'Test', 'flags': list(flags)})),
        ('Test/package.json', json.dumps({'name': 'test-plugin', 'version': version})),
        *extra,
    ])


def damaged_zip():
    """A ZIP whose compressed plugin.json cannot be read."""
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('Test/plugin.json', '{}')
    data = bytearray(output.getvalue())
    start = 30 + len('Test/plugin.json')
    data[start] = 0xFF
    return bytes(data)


class FakeGitHub:
    """Pull requests, CI runs and release files in memory."""

    repository = REPOSITORY

    def __init__(self):
        self.pulls = []
        self.runs = {}
        self.files = {}
        self.uploads = []

    def add_pull(self, pr, sha, build=None, repository=REPOSITORY):
        self.pulls = [pull for pull in self.pulls if pull['number'] != pr]
        self.pulls.append({
            'number': pr, 'title': f'Title {pr}', 'user': {'login': 'author'}, 'draft': True,
            'created_at': '2026-12-01T00:00:00Z', 'updated_at': '2026-12-02T00:00:00Z',
            'head': {'sha': sha, 'repo': repository and {'full_name': repository}},
        })
        if build is not None:
            self.runs[sha] = (repository, make_zip([('Plugin.zip', build), ('other.txt', 'ignored')]))

    def open_pulls(self):
        return self.pulls

    def assets(self):
        return {name: name for name in self.files}

    def download_asset(self, asset_id):
        return self.files[asset_id]

    def upload(self, name, data):
        self.files[name] = data
        self.uploads.append(name)

    def delete_asset(self, asset_id):
        del self.files[asset_id]

    def successful_runs(self, workflow, sha):
        assert workflow == 'ci.yml'
        return [{'id': sha, 'head_repository': {'full_name': self.runs[sha][0]}}] if sha in self.runs else []

    def artifacts(self, run_id, name):
        assert name == 'plugin-pr'
        return [{'id': run_id, 'expired': False, 'size_in_bytes': len(self.runs[run_id][1])}]

    def download_artifact(self, artifact_id):
        return self.runs[artifact_id][1]


class PublishTests(unittest.TestCase):
    def setUp(self):
        self.github = FakeGitHub()

    def run_publisher(self, *approve):
        self.github.uploads.clear()
        publisher = template.Publisher(self.github, 'Test Plugin', 'Plugin', 'plugin-pr', 'ci.yml')
        with redirect_stdout(io.StringIO()):
            return publisher.run(*approve)

    def index(self):
        return json.loads(self.github.files['index.json'])

    def listed(self):
        return [(build['pr'], build['headSha']) for build in self.index()['builds']]

    def test_same_repository_build_is_published_with_every_field(self):
        build = plugin_zip(12, SHA1, flags=['root'])
        self.github.add_pull(12, SHA1, build)
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.github.files['Plugin-pr-12.zip'], build)
        digest = hashlib.sha256(build).hexdigest()
        self.assertEqual(self.github.files['Plugin-pr-12.zip.sha256'].decode(), f'{digest}  Plugin-pr-12.zip\n')
        index = self.index()
        self.assertEqual((index['schemaVersion'], index['pluginName'], index['repository']),
                         (1, 'Test Plugin', REPOSITORY))
        self.assertEqual(index['builds'], [{
            'pr': 12, 'title': 'Title 12', 'author': 'author', 'fork': False, 'draft': True,
            'createdAt': '2026-12-01T00:00:00Z', 'updatedAt': '2026-12-02T00:00:00Z',
            'headSha': SHA1, 'version': f'1.2.3-dev.pr12.g{SHA1[:7]}', 'root': True,
            'artifactUrl': f'https://github.com/{REPOSITORY}/releases/download/pr-builds/Plugin-pr-12.zip',
            'sha256': digest,
        }])
        # Installed Decky-Metadata versions refuse a manifest without these fields.
        manifest = json.loads(self.github.files['Plugin-pr-12.manifest.json'])
        generated = manifest.pop('generatedAt')
        self.assertRegex(generated, r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(manifest, {
            'schemaVersion': 1, 'pluginName': 'Test Plugin', 'packageName': 'test-plugin',
            'version': f'1.2.3-dev.pr12.g{SHA1[:7]}', 'sourceVersion': '1.2.3',
            'tag': f'v1.2.3-dev.pr12.g{SHA1[:7]}', 'channel': 'dev', 'assetName': 'Plugin-pr-12.zip',
            'sha256': digest, 'prNumber': 12, 'headSha': SHA1, 'root': True,
        })

    def test_second_run_uploads_only_the_index(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        self.run_publisher()
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.github.uploads, ['index.json'])
        self.assertEqual(self.listed(), [(12, SHA1)])

    def test_manifest_from_an_older_publisher_is_published_again(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        self.run_publisher()
        manifest = json.loads(self.github.files['Plugin-pr-12.manifest.json'])
        del manifest['root']
        self.github.files['Plugin-pr-12.manifest.json'] = json.dumps(manifest).encode()
        self.run_publisher()
        self.assertIn('Plugin-pr-12.zip', self.github.uploads)

    def test_damaged_manifest_is_published_again(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        for manifest in ([], {'headSha': SHA1, 'root': False}):
            self.github.files.update(dict.fromkeys(('Plugin-pr-12.zip', 'Plugin-pr-12.zip.sha256'), b''))
            self.github.files['Plugin-pr-12.manifest.json'] = json.dumps(manifest).encode()
            self.assertEqual(self.run_publisher(), [])
            self.assertIn('Plugin-pr-12.zip', self.github.uploads)

    def test_index_has_no_more_builds_than_the_loader_accepts(self):
        for pr in range(1, 102):
            sha = f'{pr:040x}'
            self.github.add_pull(pr, sha, plugin_zip(pr, sha))
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual([pr for pr, _ in self.listed()], list(range(101, 1, -1)))

    def test_fork_needs_approval_of_the_current_commit(self):
        self.github.add_pull(7, SHA1, plugin_zip(7, SHA1), 'someone/Plugin')
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.listed(), [])
        self.assertEqual(len(self.run_publisher(7, SHA2)), 1)
        self.assertEqual(self.listed(), [])
        self.assertEqual(self.run_publisher(7, SHA1), [])
        self.assertEqual(self.listed(), [(7, SHA1)])
        self.assertTrue(self.index()['builds'][0]['fork'])
        # A later run keeps the approved commit.
        self.run_publisher()
        self.assertEqual(self.listed(), [(7, SHA1)])

    def test_new_commit_cancels_a_fork_approval(self):
        self.github.add_pull(7, SHA1, plugin_zip(7, SHA1), 'someone/Plugin')
        self.run_publisher(7, SHA1)
        self.github.add_pull(7, SHA2, plugin_zip(7, SHA2), 'someone/Plugin')
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.listed(), [])
        self.assertEqual(set(self.github.files), {'index.json'})

    def test_deleted_fork_is_not_treated_as_the_same_repository(self):
        self.github.add_pull(7, SHA1, plugin_zip(7, SHA1), None)
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.listed(), [])

    def test_ci_run_from_another_repository_is_ignored(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        self.github.runs[SHA1] = ('someone/Plugin', self.github.runs[SHA1][1])
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.listed(), [])

    def test_github_error_does_not_remove_an_approved_build(self):
        self.github.add_pull(7, SHA1, plugin_zip(7, SHA1), 'someone/Plugin')
        self.run_publisher(7, SHA1)
        files = dict(self.github.files)
        self.github.add_pull(8, SHA2, plugin_zip(8, SHA2))
        with mock.patch.object(self.github, 'download_asset', side_effect=RuntimeError('HTTP 502')):
            with self.assertRaises(RuntimeError):
                self.run_publisher()
        self.assertEqual(self.github.files, files)

    def test_github_error_during_publishing_removes_nothing(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        self.run_publisher()
        # A manifest from an older publisher makes the next run publish the build again.
        manifest = json.loads(self.github.files['Plugin-pr-12.manifest.json'])
        del manifest['root']
        self.github.files['Plugin-pr-12.manifest.json'] = json.dumps(manifest).encode()
        files = dict(self.github.files)
        with mock.patch.object(self.github, 'download_artifact', side_effect=RuntimeError('HTTP 502')):
            with self.assertRaises(RuntimeError):
                self.run_publisher()
        self.assertEqual(self.github.files, files)

    def test_stopped_upload_is_repaired_when_the_old_commit_comes_back(self):
        build = plugin_zip(12, SHA1)
        self.github.add_pull(12, SHA1, build)
        self.run_publisher()
        self.github.add_pull(12, SHA2, plugin_zip(12, SHA2))
        upload = self.github.upload

        def fail_after_the_zip(name, data):
            if name.endswith('.sha256'):
                raise RuntimeError('HTTP 502')
            upload(name, data)

        with mock.patch.object(self.github, 'upload', side_effect=fail_after_the_zip):
            with self.assertRaises(RuntimeError):
                self.run_publisher()
        self.assertNotEqual(self.github.files['Plugin-pr-12.zip'], build)
        self.github.add_pull(12, SHA1)
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.github.files['Plugin-pr-12.zip'], build)
        self.assertEqual(self.listed(), [(12, SHA1)])

    def test_failed_ci_removes_the_old_build(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        self.run_publisher()
        self.github.add_pull(12, SHA2)
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(set(self.github.files), {'index.json'})

    def test_closed_pull_request_is_removed_and_unrelated_files_stay(self):
        self.github.add_pull(12, SHA1, plugin_zip(12, SHA1))
        self.github.files['notes.txt'] = b''
        self.run_publisher()
        self.github.pulls.clear()
        self.assertEqual(self.run_publisher(), [])
        self.assertEqual(self.listed(), [])
        self.assertEqual(set(self.github.files), {'index.json', 'notes.txt'})

    def test_approval_without_a_build_or_an_open_pull_request_fails(self):
        self.github.add_pull(7, SHA1, repository='someone/Plugin')
        self.assertEqual(len(self.run_publisher(7, SHA1)), 1)
        self.assertEqual(len(self.run_publisher(8, SHA1)), 1)

    def test_invalid_builds_are_refused_and_do_not_stop_a_valid_build(self):
        link = zipfile.ZipInfo('Test/link')
        link.external_attr = 0o120777 << 16
        invalid = {
            'wrong name': plugin_zip(1, SHA1, name='Other'),
            'wrong version': plugin_zip(1, SHA1, version='1.2.3'),
            'other pull request': plugin_zip(2, SHA1),
            'other commit': plugin_zip(1, SHA2),
            'unsafe path': plugin_zip(1, SHA1, extra=[('Test/../../x', '')]),
            'absolute path': plugin_zip(1, SHA1, extra=[('/x', '')]),
            'symbolic link': plugin_zip(1, SHA1, extra=[(link, '/etc/passwd')]),
            'two folders': plugin_zip(1, SHA1, extra=[('Other/plugin.json', '{}')]),
            'file outside the folder': plugin_zip(1, SHA1, extra=[('README', '')]),
            'no plugin.json': make_zip([('Test/package.json', '{}')]),
            'no author': make_zip([('Test/plugin.json', '{"name": "Test Plugin", "flags": []}')]
                                  + [('Test/package.json', '{}')]),
            'colon in the folder name': plugin_zip(1, SHA1).replace(b'Test/', b'Te:t/'),
            'damaged data': damaged_zip(),
            'damaged file name': make_zip([('Té/plugin.json', '{}')]).replace('é'.encode(), b'\xff\xff'),
            'wrong api_version': make_zip([
                ('Test/plugin.json', '{"name": "Test Plugin", "author": "", "flags": [], "api_version": "1"}'),
                ('Test/package.json', '{}'),
            ]),
            'not a ZIP': b'text',
        }
        for reason, build in invalid.items():
            with self.subTest(reason):
                self.github = FakeGitHub()
                self.github.add_pull(1, SHA1, build)
                self.github.add_pull(3, SHA2, plugin_zip(3, SHA2))
                errors = self.run_publisher()
                self.assertEqual(len(errors), 1, errors)
                self.assertIn('PR #1', errors[0])
                self.assertEqual(self.listed(), [(3, SHA2)])


if __name__ == '__main__':
    unittest.main()
