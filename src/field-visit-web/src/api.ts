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
};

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