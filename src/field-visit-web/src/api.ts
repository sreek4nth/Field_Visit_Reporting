// Same-origin JSON client (P3.1 Firebase adapter). Sign-in uses Firebase Authentication; every API request carries
// the current Firebase ID token as a bearer token. Paths, payloads and error codes are unchanged from P03, so the
// views are unchanged. Bearer tokens are not sent automatically by the browser, so no CSRF token is needed.
import { signInWithEmailAndPassword, signOut as firebaseSignOut } from 'firebase/auth';
import { auth } from './firebase';

export type Role = 'owner' | 'executive';
export type AccountStatus = 'pending_activation' | 'active' | 'inactive';
export type PlaceType = 'office' | 'doctor_clinic' | 'medical_store';

export interface Session {
  accountId: string;
  displayName: string;
  role: Role;
  teamId: string;
  timeZone: string;
}

export interface Executive {
  id: string;
  displayName: string;
  email: string;
  status: AccountStatus;
  invitationExpiresAtUtc: string | null;
  /** Imported active account without a Firebase credential: the owner sends a new link. */
  needsNewLink?: boolean;
}

export interface NewExecutive extends Executive {
  activationUrl: string;
}

export interface Invitation {
  id: string;
  activationUrl: string;
  invitationExpiresAtUtc: string;
}

export interface Place {
  id: string;
  name: string;
  type: PlaceType;
}

export interface AdminPlace extends Place {
  isActive: boolean;
}

export type Outcome = 'met' | 'contact_unavailable' | 'follow_up_needed';
export type LocationStatus = 'captured' | 'unavailable';

export interface VisitPayload {
  submissionId: string;
  placeId: string;
  outcome: Outcome;
  note: string | null;
  visitedAtUtc: string;
  location: {
    status: LocationStatus;
    latitude: number | null;
    longitude: number | null;
    accuracyMetres: number | null;
  };
}

export interface VisitSummary {
  id: string;
  placeId: string;
  placeName: string;
  placeType: PlaceType;
  outcome: Outcome;
  note: string | null;
  visitedAtUtc: string;
  receivedAtUtc: string;
  locationStatus: LocationStatus;
}

export interface MyVisitsToday {
  businessDate: string;
  timeZone: string;
  items: VisitSummary[];
}

export interface ReportQuery {
  from?: string;
  to?: string;
  executiveId?: string;
  placeType?: PlaceType;
  page?: number;
  pageSize?: number;
}

export interface ReportRow extends Omit<VisitSummary, 'receivedAtUtc'> {
  executiveId: string;
  executiveName: string;
}

export interface VisitReport {
  timeZone: string;
  from: string;
  to: string;
  totalVisits: number;
  byDay: { date: string; count: number }[];
  byExecutive: { executiveId: string; executiveName: string; count: number }[];
  page: number;
  pageSize: number;
  items: ReportRow[];
}

export interface VisitDetail extends ReportRow {
  receivedAtUtc: string;
  location: {
    status: LocationStatus;
    latitude: number | null;
    longitude: number | null;
    accuracyMetres: number | null;
  };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fieldErrors: Record<string, string[]> = {},
  ) {
    super(message);
  }

  get isNetwork() {
    return this.status === 0;
  }

  /** The request may or may not have been applied: retry with the same payload. */
  get isUncertain() {
    return this.status === 0 || this.status === 408 || this.status >= 500;
  }
}

/** Kept for the existing call sites; there is no request-verification token with bearer authentication. */
export function resetRequestToken() {
  // no-op since P3.1
}

async function bearer(): Promise<string | null> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    throw new ApiError(0, 'network', 'The server could not be reached. Check your connection and try again.');
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = await bearer();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ApiError(0, 'network', 'The server could not be reached. Check your connection and try again.');
  }

  const isJson = response.headers.get('content-type')?.includes('json') ?? false;
  const data = isJson ? await response.json().catch(() => null) : null;

  if (!response.ok) {
    const code: string = data?.code ?? `http_${response.status}`;
    // The account was deactivated or changed: drop the local Firebase session so it is not reused.
    if (response.status === 401 && token) await firebaseSignOut(auth).catch(() => undefined);
    throw new ApiError(response.status, code, data?.title ?? 'Something went wrong. Try again.', data?.errors ?? {});
  }

  return data as T;
}

/** Maps Firebase Authentication errors to the P03 sign-in errors. */
function signInError(error: unknown): ApiError {
  const code = (error as { code?: string })?.code ?? '';
  if (code === 'auth/too-many-requests') return new ApiError(429, 'too_many_attempts', 'Too many attempts. Wait a minute and try again.');
  if (code === 'auth/network-request-failed') return new ApiError(0, 'network', 'The server could not be reached. Check your connection and try again.');
  return new ApiError(401, 'invalid_credentials', 'The email or password is not correct.');
}

export const api = {
  status: () => send<{ service: string; status: string }>('GET', '/status'),

  getSession: async (): Promise<Session | null> => {
    await auth.authStateReady();
    if (!auth.currentUser) return null;
    try {
      return await send<Session>('GET', '/session');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  signIn: async (email: string, password: string): Promise<Session> => {
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error) {
      throw signInError(error);
    }
    try {
      return await send<Session>('GET', '/session');
    } catch (error) {
      // Signed in to Firebase but the account is not active here (inactive, not yet activated, or imported
      // without a credential): same answer as a wrong password, and no session is kept.
      await firebaseSignOut(auth).catch(() => undefined);
      if (error instanceof ApiError && error.status === 401) throw new ApiError(401, 'invalid_credentials', 'The email or password is not correct.');
      throw error;
    }
  },
  signOut: async (): Promise<void> => {
    await firebaseSignOut(auth);
  },
  redeem: (token: string, password: string) => send<void>('POST', '/activations/redeem', { token, password }),

  listExecutives: () => send<Executive[]>('GET', '/admin/executives'),
  addExecutive: (displayName: string, email: string) =>
    send<NewExecutive>('POST', '/admin/executives', { displayName, email }),
  reissueInvitation: (id: string) => send<Invitation>('POST', `/admin/executives/${id}/activation`),
  deactivateExecutive: (id: string) => send<void>('POST', `/admin/executives/${id}/deactivate`),

  searchPlaces: (q: string) => send<Place[]>('GET', `/places?q=${encodeURIComponent(q)}`),
  listAdminPlaces: () => send<AdminPlace[]>('GET', '/admin/places'),
  addPlace: (name: string, type: PlaceType) => send<AdminPlace>('POST', '/admin/places', { name, type }),
  updatePlace: (id: string, name: string, type: PlaceType) =>
    send<AdminPlace>('PUT', `/admin/places/${id}`, { name, type }),
  deactivatePlace: (id: string) => send<void>('POST', `/admin/places/${id}/deactivate`),

  submitVisit: (payload: VisitPayload) => send<VisitSummary>('POST', '/visits', payload),
  myVisitsToday: () => send<MyVisitsToday>('GET', '/visits/mine/today'),

  visitReport: (query: ReportQuery) => send<VisitReport>('GET', `/reports/visits${toQueryString(query)}`),
  visitDetail: (id: string) => send<VisitDetail>('GET', `/reports/visits/${encodeURIComponent(id)}`),
  exportVisits: (query: ReportQuery) => downloadCsv(`/reports/visits/export${toQueryString({ ...query, page: undefined, pageSize: undefined })}`),
};

function toQueryString(query: ReportQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Fetches the whole CSV before handing it to the browser, so an interrupted download is reported as a failure. */
async function downloadCsv(path: string): Promise<{ fileName: string; blob: Blob }> {
  const token = await bearer();
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      headers: { Accept: 'text/csv, application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new ApiError(0, 'network', 'The download could not start. Check your connection and try again.');
  }
  if (!response.ok) {
    const data = response.headers.get('content-type')?.includes('json') ? await response.json().catch(() => null) : null;
    throw new ApiError(response.status, data?.code ?? `http_${response.status}`, data?.title ?? 'The download failed. Try again.', data?.errors ?? {});
  }
  let blob: Blob;
  try {
    blob = await response.blob();
  } catch {
    throw new ApiError(0, 'network', 'The download was interrupted. Try again.');
  }
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  return { fileName: match ? decodeURIComponent(match[1]) : 'visits.csv', blob };
}

export const placeTypeLabels: Record<PlaceType, string> = {
  office: 'Office',
  doctor_clinic: 'Doctor/Clinic',
  medical_store: 'Medical Store',
};

export const statusLabels: Record<AccountStatus, string> = {
  pending_activation: 'Pending activation',
  active: 'Active',
  inactive: 'Inactive',
};

export const outcomeLabels: Record<Outcome, string> = {
  met: 'Met',
  contact_unavailable: 'Contact unavailable',
  follow_up_needed: 'Follow-up needed',
};

export const locationStatusLabels: Record<LocationStatus, string> = {
  captured: 'Location captured',
  unavailable: 'Location unavailable',
};