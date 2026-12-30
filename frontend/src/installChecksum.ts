// Fork: older install prompts also use the string 'False' for an absent checksum.
export function missingChecksum(hash: string | false | null): boolean {
  return !hash || hash === 'False';
}
