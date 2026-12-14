import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { AuthService } from '../services/auth.service';

export const authGuard: CanActivateFn = () => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.isAuthenticated()) {
    return true;
  }

  // If token exists but is expired, attempt refresh
  const token = authService.getAccessToken();
  if (token && authService.isTokenExpired(token)) {
    // Token expired — redirect to login
    // The interceptor handles refresh for API calls,
    // but for route navigation we redirect to login
    router.navigate(['/auth/login'], {
      queryParams: { returnUrl: window.location.pathname }
    });
    return false;
  }

  // No token at all — redirect to login
  router.navigate(['/auth/login'], {
    queryParams: { returnUrl: window.location.pathname }
  });
  return false;
};
