// Problem Details responses with the same `code` values as P03 (Set 02 04_HTTP_Contract.md, Error handling).
import type { Response } from 'express';

export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly title: string,
    readonly errors?: Record<string, string[]>,
  ) {
    super(title);
  }
}

const typeFor: Record<number, string> = {
  400: 'https://tools.ietf.org/html/rfc9110#section-15.5.1',
  401: 'https://tools.ietf.org/html/rfc9110#section-15.5.2',
  403: 'https://tools.ietf.org/html/rfc9110#section-15.5.4',
  404: 'https://tools.ietf.org/html/rfc9110#section-15.5.5',
  409: 'https://tools.ietf.org/html/rfc9110#section-15.5.10',
  429: 'https://tools.ietf.org/html/rfc6585#section-4',
  500: 'https://tools.ietf.org/html/rfc9110#section-15.6.1',
};

export function sendProblem(res: Response, problem: Problem): void {
  res.status(problem.status).type('application/problem+json').send(JSON.stringify({
    type: typeFor[problem.status],
    title: problem.title,
    status: problem.status,
    ...(problem.errors ? { errors: problem.errors } : {}),
    code: problem.code,
  }));
}

export const Problems = {
  validation: (errors: Record<string, string[]>) => new Problem(400, 'validation_failed', 'Some fields need attention.', errors),
  field: (field: string, message: string) => Problems.validation({ [field]: [message] }),
  unauthenticated: (code: 'not_signed_in' | 'session_ended' = 'not_signed_in') => new Problem(401, code, 'Sign in to continue.'),
  forbidden: () => new Problem(403, 'forbidden', 'Your account cannot perform this action.'),
  notFound: () => new Problem(404, 'not_found', 'The record was not found.'),
  invalidActivation: () => new Problem(400, 'invalid_activation', 'This activation link is not valid. Ask your owner for a new link.'),
  conflict: (code: string, title: string) => new Problem(409, code, title),
  tooManyAttempts: () => new Problem(429, 'too_many_attempts', 'Too many attempts. Wait a minute and try again.'),
};