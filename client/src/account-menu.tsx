import { ChevronDown, Home, Keyboard, LogOut, Moon, Search, Settings, Sun } from 'lucide-react';
import { useShellActions } from './shell-actions';
import { MenuRow, PopoverMenu } from './popover-menu';

const searchHint = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K';

export function AccountMenu({ name, plan, email, dark, toggleTheme, manage, logout }: {
  name: string;
  plan: string;
  email?: string;
  dark: boolean;
  toggleTheme: () => void;
  manage?: () => void;
  logout: () => void;
}) {
  const { search, shortcuts } = useShellActions();
  return <PopoverMenu label="Account" side="above" className="account-trigger" trigger={<>
    <span className="avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
    <strong>{name}</strong><small>· {plan}</small><ChevronDown aria-hidden="true"/>
  </>}>
    {email && <p title={email}>{email}</p>}
    {manage && <MenuRow icon={<Settings/>} onClick={manage}>Manage account</MenuRow>}
    <MenuRow icon={<Search/>} hint={searchHint} onClick={search}>Search</MenuRow>
    <MenuRow icon={dark ? <Sun/> : <Moon/>} onClick={toggleTheme}>{dark ? 'Light theme' : 'Dark theme'}</MenuRow>
    <MenuRow icon={<Keyboard/>} hint="?" onClick={shortcuts}>Keyboard shortcuts</MenuRow>
    <hr/>
    <MenuRow icon={<Home/>} href="/">Home page</MenuRow>
    <hr/>
    <MenuRow icon={<LogOut/>} onClick={logout}>Log out</MenuRow>
  </PopoverMenu>;
}
