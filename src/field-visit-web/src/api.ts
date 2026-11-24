// Same-origin JSON client. Session cookies are HttpOnly; the request-verification token is kept in memory only.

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

let requestToken: string | null = null;

/** Call after any identity change (sign-in, sign-out, activation). */
export function resetRequestToken() {
  requestToken = null;
}

async function getRequestToken(): Promise<string> {
  if (!requestToken) {
    const result = await send<{ requestToken: string }>('GET', '/session/csrf');
    requestToken = result.requestToken;
  }
  return requestToken;
}

async function send<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
  const isMutation = method !== 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (isMutation) headers['X-CSRF-TOKEN'] = await getRequestToken();

  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ApiError(0, 'network', 'The server could not be reached. Check your connection and try again.');
  }

  const isJson = response.headers.get('content-type')?.includes('json') ?? false;
  const data = isJson ? await response.json().catch(() => null) : null;

  if (!response.ok) {
    const code: string = data?.code ?? `http_${response.status}`;
    if (isMutation && !retried && code === 'request_verification_failed') {
      resetRequestToken();
      return send<T>(method, path, body, true);
    }
    throw new ApiError(response.status, code, data?.title ?? 'Something went wrong. Try again.', data?.errors ?? {});
  }

  return data as T;
}

export const api = {
  status: () => send<{ service: string; status: string }>('GET', '/status'),

  getSession: async (): Promise<Session | null> => {
    try {
      return await send<Session>('GET', '/session');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  signIn: (email: string, password: string) => send<Session>('POST', '/session', { email, password }),
  signOut: () => send<void>('DELETE', '/session'),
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
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      headers: { Accept: 'text/csv, application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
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