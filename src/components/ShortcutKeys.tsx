import { Fragment } from "react";

import { hotkeyTokens } from "../lib/hotkey";

/** Renders a stored shortcut as the keycap sequence used in paper-card hints. */
export function ShortcutKeys({ hotkey }: { hotkey: string }) {
  const tokens = hotkeyTokens(hotkey);
  return (
    <>
      {tokens.map((token, index) => (
        <Fragment key={`${token}-${index}`}>
          {index > 0 && <span className="plus">+</span>}
          <kbd className="paper-kbd">{token}</kbd>
        </Fragment>
      ))}
    </>
  );
}
