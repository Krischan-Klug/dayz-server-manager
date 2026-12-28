import type { ReactNode } from 'react';

/** Line icons on a 24 × 24 grid. They take the text colour and are 1em large unless CSS says otherwise. */
export type Icon = () => ReactNode;

/** `box` crops the grid to the drawing (x, y, width, height), for an icon that lines up with text by its outline; it stays 1em high. */
const icon = (shape: ReactNode, [x, y, width, height] = [0, 0, 24, 24]): Icon =>
  function Svg() {
    return (
      <svg
        className="icon"
        viewBox={`${x} ${y} ${width} ${height}`}
        width={`${width / height}em`}
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {shape}
      </svg>
    );
  };

/** The logo: a can with a bean on it, cropped to its outline. The tab icon (`public/favicon.svg`) is the same shape. */
export const BeansIcon = icon(
  <>
    <ellipse cx="12" cy="5.5" rx="6.5" ry="2.5" />
    <path d="M5.5 5.5v13c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-13" />
    <ellipse cx="12" cy="14" rx="2.6" ry="1.6" transform="rotate(-30 12 14)" />
  </>,
  [4.5, 2, 15, 20],
);

// --- Navigation ------------------------------------------------------------

/** Three lines, for the button that opens the menu of a narrow window. */
export const MenuIcon = icon(<path d="M4 6h16M4 12h16M4 18h16" />);

export const CloseIcon = icon(<path d="M6 6l12 12M18 6L6 18" />);

export const OverviewIcon = icon(
  <>
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
  </>,
);

export const ConsoleIcon = icon(<path d="M4 17l6-5-6-5M12 19h8" />);

export const ModsIcon = icon(<path d="M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8" />);

export const ConfigIcon = icon(
  <>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </>,
);

export const BackupsIcon = icon(
  <>
    <rect x="3" y="4" width="18" height="5" rx="1" />
    <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
  </>,
);

export const TransferIcon = icon(<path d="M7 20V4M3 8l4-4 4 4M17 4v16M13 16l4 4 4-4" />);

// --- Config sections -------------------------------------------------------

/** Three linked nodes, for the outgoing hooks. */
export const HookIcon = icon(
  <>
    <circle cx="6" cy="18" r="2.5" />
    <circle cx="18" cy="18" r="2.5" />
    <circle cx="12" cy="6" r="2.5" />
    <path d="M10.8 8.2L7.2 15.8M13.2 8.2l3.6 7.6M8.5 18h7" />
  </>,
);

export const KeyIcon = icon(
  <>
    <circle cx="8" cy="16" r="4" />
    <path d="M11 13l9-9M16 8l3 3M18 6l2 2" />
  </>,
);

export const GamepadIcon = icon(
  <>
    <path d="M7 7h10a5 5 0 0 1 0 10c-1.5 0-2.5-.8-3-2h-4c-.5 1.2-1.5 2-3 2A5 5 0 0 1 7 7z" />
    <path d="M7 10v4M5 12h4M16 11h.01M18 13h.01" />
  </>,
);

export const FileTreeIcon = icon(
  <>
    <rect x="3" y="3" width="6" height="5" rx="1" />
    <rect x="14" y="10" width="7" height="5" rx="1" />
    <rect x="14" y="17" width="7" height="5" rx="1" />
    <path d="M6 8v11.5h8M6 12.5h8" />
  </>,
);

/** A loot chest, for the economy files. */
export const ChestIcon = icon(
  <>
    <rect x="3" y="10" width="18" height="10" rx="1" />
    <path d="M3 10V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v2M10 10v3h4v-3" />
  </>,
);

/** A table with a header row and a name column, for the loot types. */
export const LootTableIcon = icon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="1" />
    <path d="M3 9h18M3 14.5h18M9 9v11" />
  </>,
);

/** A person with a list, for the users of the manager. */
export const UserListIcon = icon(
  <>
    <circle cx="8" cy="8" r="3.5" />
    <path d="M2 20a6 6 0 0 1 12 0M16 8h6M16 12h6M17 16h5" />
  </>,
);

/** A speech bubble, for the in-game messages. */
export const MessageIcon = icon(<path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V6a1 1 0 0 1 1-1zM8 10h8M8 13h5" />);

// --- Players sections ------------------------------------------------------

/** Two speech bubbles: the chat of players. */
export const ChatIcon = icon(<path d="M4 4h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H8l-4 3V5a1 1 0 0 1 1-1zM16 8h3a1 1 0 0 1 1 1v10l-3-2.5h-7a1 1 0 0 1-1-1V13" />);

/** A dot with waves, for who is online now. */
export const OnlineIcon = icon(
  <>
    <circle cx="12" cy="12" r="2" />
    <path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14" />
  </>,
);

/** A card with a person, for players seen before. */
export const ContactsIcon = icon(
  <>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="10" cy="10" r="2.5" />
    <path d="M6 16.5a4 4 0 0 1 8 0M16 9h2M16 13h2" />
  </>,
);

export const BanIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M5.6 5.6l12.8 12.8" />
  </>,
);

/** A shield with a check, for the whitelist. */
export const ShieldIcon = icon(<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6l8-3zM8.5 12l2.5 2.5 4.5-5" />);

/** A queue with the first place marked, for the priority queue. */
export const QueueIcon = icon(<path d="M10 6h10M10 12h10M10 18h10M4 7.5l2-2v4M4 12h.01M4 18h.01" />);

// --- Console sections ------------------------------------------------------

/** A pulse, for the live log. */
export const LiveIcon = icon(<path d="M3 12h4l3-7 4 14 3-7h4" />);

/** A page with lines, for log files. */
export const LogFileIcon = icon(<path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M8 13h8M8 17h6" />);

// --- Card titles -----------------------------------------------------------

/** A line going up between two axes, for the server's load. */
export const ChartIcon = icon(<path d="M4 4v16h16M8 15l3.5-4 3 2.5L19 8" />);

/** An eraser, for wiping the world. */
export const WipeIcon = icon(<path d="M16 4l5 5-10 10H6l-3-3L16 4zM9.5 8.5l6 6M11 19h10" />);

export const ServerIcon = icon(
  <>
    <rect x="3" y="4" width="18" height="7" rx="1" />
    <rect x="3" y="13" width="18" height="7" rx="1" />
    <path d="M7 7.5h.01M7 16.5h.01" />
  </>,
);

export const UsersIcon = icon(
  <>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 7M21 20a6 6 0 0 0-3.5-5.5" />
  </>,
);

/** One person, for the signed-in user. */
export const PersonIcon = icon(
  <>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </>,
);

export const HistoryIcon = icon(<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8M3 3v5h5M12 7v5l3 2" />);

export const SearchIcon = icon(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-4-4" />
  </>,
);

export const HelpIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" />
  </>,
);

// --- Actions ---------------------------------------------------------------

/** Two columns of three dots: the handle to drag an item by. */
export const GripIcon = icon(<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" strokeWidth={3} />);

export const ArrowUpIcon = icon(<path d="M12 19V5M5 12l7-7 7 7" />);

export const ArrowDownIcon = icon(<path d="M12 5v14M5 12l7 7 7-7" />);

export const ChevronDownIcon = icon(<path d="M6 9l6 6 6-6" />);

export const TrashIcon = icon(<path d="M4 7h16M9 7V4h6v3M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M10 11v6M14 11v6" />);

export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);

export const DownloadIcon = icon(<path d="M12 4v12M7 11l5 5 5-5M4 20h16" />);

export const UploadIcon = icon(<path d="M12 16V4M7 9l5-5 5 5M4 20h16" />);

export const StartIcon = icon(<path d="M7 4l13 8-13 8V4z" />);

export const StopIcon = icon(<rect x="5" y="5" width="14" height="14" rx="2" />);

export const RestartIcon = icon(<path d="M20 12a8 8 0 1 1-2.6-5.9L20 8.5M20 4v4.5h-4.5" />);

export const RefreshIcon = icon(
  <path d="M4 12a8 8 0 0 1 13.66-5.66L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.66 5.66L4 15.5M4 20v-4.5h4.5" />,
);

export const ExternalIcon = icon(
  <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
);

export const SaveIcon = icon(
  <path d="M5 4h11l4 4v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 4v5h7V4M8 20v-6h8v6" />,
);

export const CheckIcon = icon(<path d="M5 12.5l4.5 4.5L19 7.5" />);
