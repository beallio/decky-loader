import { ScrollPanel } from '@decky/ui';
import { CSSProperties, FC, ReactNode } from 'react';

// Fork: @decky/ui types only children; Steam's ScrollPanel forwards style to its scroll container.
const SteamScrollPanel = ScrollPanel as FC<{ children?: ReactNode; style?: CSSProperties }>;

export default SteamScrollPanel;
