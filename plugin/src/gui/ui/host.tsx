// The host declares its components as methods of one object; rendering `<ctx.ui.Select>` would
// reference a method without its object, so each is called on it here.
import { usePlugin } from "@opencode/plugin/gui";
import type {
  UiButtonProps,
  UiIconProps,
  UiTooltipProps,
  UiDialogProps,
  UiIconButtonProps,
  UiLoaderProps,
  UiMenuProps,
  UiSelectProps,
  UiSettingsLayoutProps,
  UiSettingsRowProps,
  UiSettingsSectionProps,
  UiSwitchProps,
  UiTextInputProps,
} from "@opencode/plugin/gui";

const ui = () => usePlugin().ui;

export const Button = (props: UiButtonProps) => ui().Button(props);
export const Dialog = (props: UiDialogProps) => ui().Dialog(props);
export const Icon = (props: UiIconProps) => ui().Icon(props);
export const Tooltip = (props: UiTooltipProps) => ui().Tooltip(props);
export const Menu = (props: UiMenuProps) => ui().Menu(props);
export const IconButton = (props: UiIconButtonProps) => ui().IconButton(props);
export const Loader = (props: UiLoaderProps) => ui().Loader(props);
export const Select = <T extends string>(props: UiSelectProps<T>) => ui().Select(props);
export const SettingsLayout = (props: UiSettingsLayoutProps) => ui().SettingsLayout(props);
export const SettingsSection = (props: UiSettingsSectionProps) => ui().SettingsSection(props);
export const SettingsRow = (props: UiSettingsRowProps) => ui().SettingsRow(props);
export const Switch = (props: UiSwitchProps) => ui().Switch(props);
export const TextInput = (props: UiTextInputProps) => ui().TextInput(props);
