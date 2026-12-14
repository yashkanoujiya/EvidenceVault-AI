import { CanActivateFn, ActivatedRouteSnapshot, Router } from '@angular/router';
import { inject } from '@angular/core';
import { AuthService } from '../services/auth.service';

/**
 * Guard that protects routes by RBAC role.
 * Usage in route config:
 *   { path: 'admin', canActivate: [authGuard, roleGuard], data: { roles: ['admin'] } }
 *   { path: 'audit', canActivate: [authGuard, roleGuard], data: { roles: ['admin', 'reviewer'] } }
 */
export const roleGuard: CanActivateFn = (route: ActivatedRouteSnapshot) => {
  const authService = inject(AuthService);
  const router = inject(Router);

  const requiredRoles = route.data['roles'] as string[] | undefined;

  if (!requiredRoles || requiredRoles.length === 0) {
    // No roles specified — allow access (authGuard should handle authentication)
    return true;
  }

  if (!authService.isAuthenticated()) {
    router.navigate(['/auth/login']);
    return false;
  }

  if (authService.hasRole(requiredRoles)) {
    return true;
  }

  // User is authenticated but lacks the required role
  router.navigate(['/unauthorized']);
  return false;
};
