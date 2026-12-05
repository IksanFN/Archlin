import { messageForError } from './client-errors';

// A load no navigation started is invisible to the route guard, so a lost session would stay on screen as a failed list.
export function redirectIfSessionLost(error: unknown, goTo: (to: '/login') => void): boolean {
  if (messageForError(error).kind !== 'redirect_login') return false;
  goTo('/login');
  return true;
}
