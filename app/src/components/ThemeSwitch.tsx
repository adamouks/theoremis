// Light or dark, one click from anywhere in the sidebar: a switch of its own beside the account
// row rather than a setting behind it. Settings › Appearance also offers to follow the system.

import { setThemeChoice, useTheme } from "../lib/theme";
import { Moon, Sun } from "./Icons";
import { Segmented } from "./ui/segmented";

export function ThemeSwitch({ shortcut }: { shortcut: string }) {
  const theme = useTheme();
  return (
    <Segmented
      size="sm"
      label="Appearance"
      value={theme}
      onChange={setThemeChoice}
      options={[
        { value: "light", label: <Sun />, name: "Light", tip: "Light", shortcut },
        { value: "dark", label: <Moon />, name: "Dark", tip: "Dark", shortcut },
      ]}
    />
  );
}
