import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { inject } from '@angular/core';
import { AuthService } from '../services/auth.service';

/** Route the guard redirects to when {@code mustChangePassword} is true. */
const CHANGE_PASSWORD_PATH = '/auth/change-password';

/**
 * Subset of the access-token claim shape consulted by this guard. We avoid
 * importing the full {@code TokenPayload} from {@link AuthService} because it
 * is internal there, and because Requirement 4.10 only needs the boolean
 * {@code mustChangePassword} claim — every other field is irrelevant here.
 */
interface MustChangePasswordClaim {
  mustChangePassword?: boolean;
}

/**
 * Decodes the JWT body and returns the {@code mustChangePassword} claim.
 *
 * Returns {@code false} for any structurally invalid token; an absent token
 * is handled by {@link authGuard}, so we don't double-redirect here.
 */
function readMustChangePassword(token: string | null): boolean {
  if (!token) {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return false;
  }
  try {
    const payload = JSON.parse(atob(parts[1])) as MustChangePasswordClaim;
    return payload.mustChangePassword === true;
  } catch {
    return false;
  }
}

/**
 * Route guard that enforces Requirement 4.10: any user whose access-token
 * carries {@code mustChangePassword: true} must complete the change-password
 * flow before reaching any other authenticated route.
 *
 * Behavior:
 *  - If the claim is absent or {@code false}, navigation proceeds.
 *  - If the claim is {@code true} and the requested route is already
 *    {@code /auth/change-password}, navigation proceeds (otherwise the user
 *    would be unable to satisfy the gate).
 *  - Otherwise, returns a {@link UrlTree} redirecting to
 *    {@code /auth/change-password}.
 *
 * Composes cleanly with {@link authGuard}: place it after the auth guard so
 * unauthenticated users are caught first.
 */
export const mustChangePasswordGuard: CanActivateFn = (): boolean | UrlTree => {
  const authService = inject(AuthService);
  const router = inject(Router);

  const token = authService.getAccessToken();
  if (!readMustChangePassword(token)) {
    return true;
  }

  // Already on the change-password page — allow so the user can satisfy the gate.
  const currentPath = router.url.split('?')[0];
  if (currentPath === CHANGE_PASSWORD_PATH) {
    return true;
  }

  return router.createUrlTree([CHANGE_PASSWORD_PATH]);
};
