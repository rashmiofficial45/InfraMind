import { createContext, useContext } from 'react';

// Menus inside the sidebar can open dialogs that belong to the shell.
export type ShellActions = { search: () => void; shortcuts: () => void };
export const ShellActionsContext = createContext<ShellActions>({ search() {}, shortcuts() {} });
export const useShellActions = () => useContext(ShellActionsContext);
