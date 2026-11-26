import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Remembers a protected URL the user landed on while logged out (e.g. the email
// "Track pickup" link -> /OrderTracking?bookingId=...), so that after they log in
// we can send them straight to it instead of dropping them on the dashboard.
let pendingUrl: string | null = null;

// True when the app was opened via a referral link (?ref=CODE). Used to send a
// logged-out visitor to Login (the signup form) even when the link's path has no
// matching route and would otherwise resolve to NotFound.
let pendingReferral = false;

// Authenticated routes worth returning to after login, keyed by lower-case path.
// The path is matched case-insensitively against window.location.pathname; the
// value is the exact route name to open (route names are case-sensitive, so
// /carbonfootprint must still open CarbonFootprint).
const PROTECTED_ROUTES: Record<string, string> = {
  '/ordertracking': 'OrderTracking',
  '/bookingdetails': 'BookingDetails',
  '/wallet': 'Wallet',
  '/orders': 'Orders',
  '/profile': 'Profile',
  '/redeem': 'Redeem',
  '/redeemhistory': 'RedeemHistory',
  '/quiz': 'Quiz',
  '/referral': 'Referral',
  '/schedulepickup': 'SchedulePickup',
  '/carbonfootprint': 'CarbonFootprint',
  '/carbonassessment': 'CarbonAssessment',
  '/carbonjourney': 'CarbonJourney',
  '/carboninsights': 'CarbonInsights',
};
const PROTECTED = Object.keys(PROTECTED_ROUTES);

// Routes that live inside the home tabs (the App route), not on the root stack.
const TAB_ROUTES = new Set(['Dashboard', 'Orders', 'Wallet', 'Store']);

// Capture as early as possible (before the router rewrites the URL). No-op unless
// the current URL is a protected route on web.
export function capturePendingDeepLink(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;

  // Referral link opened while logged out. The share link is /login?ref=CODE (older
  // links used /register?ref=CODE, which has no route and lands on NotFound). Grab the
  // code here, before the router rewrites the URL and drops the query string, and store
  // it under the same key the signup form reads. Also flag it so onReady can send the
  // user to Login regardless of the path they arrived on.
  try {
    const ref = new URLSearchParams(window.location.search).get('ref');
    if (ref && ref.trim()) {
      pendingReferral = true;
      AsyncStorage.setItem('pendingReferralCode', ref.trim().toUpperCase()).catch(() => {});
    }
  } catch (_) { /* URL not parseable */ }

  const path = (window.location.pathname || '').replace(/\/+$/, '').toLowerCase();
  if (PROTECTED.some((p) => path === p || path.startsWith(p + '/'))) {
    pendingUrl = window.location.pathname + window.location.search;
  }
}

// Remember a protected screen to open after login — used by logged-out teasers
// (e.g. the landing page's carbon footprint card) that send the visitor to Login.
export function setPendingDeepLink(path: string): void {
  pendingUrl = path;
}

export function hasPendingReferral(): boolean {
  return pendingReferral;
}

export function clearPendingDeepLink(): void {
  pendingUrl = null;
}

export function hasPendingDeepLink(): boolean {
  return !!pendingUrl;
}

// After a successful login, send the user to the remembered deep link (once).
// Returns true if it navigated; if it returns false the caller opens App itself.
// Route name comes from the path; query params (e.g. ?bookingId=) become
// navigation params.
export function consumePendingDeepLink(navigation: any): boolean {
  if (!pendingUrl || !navigation) return false;
  const url = pendingUrl;
  pendingUrl = null;
  try {
    const qIdx = url.indexOf('?');
    const path = (qIdx >= 0 ? url.slice(0, qIdx) : url).replace(/^\/+|\/+$/g, '');
    if (!path) return false;
    const routeName = PROTECTED_ROUTES['/' + path.toLowerCase()] ?? path;
    const params: Record<string, string> = {};
    const query = qIdx >= 0 ? url.slice(qIdx + 1) : '';
    if (query) {
      query.split('&').forEach((pair) => {
        const [k, v] = pair.split('=');
        if (k) params[decodeURIComponent(k)] = decodeURIComponent(v || '');
      });
    }
    // Home tabs (Wallet, Orders, ...) open inside the tab navigator.
    if (TAB_ROUTES.has(routeName)) {
      navigation.replace('App', { screen: routeName, params });
      return true;
    }
    // Swap Login for [App, target] in one step, keeping the stack the same size.
    // On web the browser then replaces the /login history entry instead of adding
    // a new one, so Back from the target skips Login and returns to the page
    // before it, e.g. the landing page (KAR-590). In-app back still goes to App.
    const state = navigation.getState?.();
    const index: number = typeof state?.index === 'number' ? state.index : 0;
    const target = { name: routeName, params };
    const routes = index > 0
      ? [...state.routes.slice(0, index - 1), { name: 'App' }, target]
      : [target];
    // Pass the full stack state (stale: false, same key). A partial reset makes
    // React Navigation rebuild the stack under a new key, and the browser's
    // saved history entries (e.g. the landing page) point at the old key, so
    // Back would change the URL but not the screen.
    navigation.reset(
      state
        ? { ...state, stale: false, index: routes.length - 1, routes }
        : { index: routes.length - 1, routes }
    );
    return true;
  } catch (_) {
    return false;
  }
}
