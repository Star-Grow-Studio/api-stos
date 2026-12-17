import { AsyncLocalStorage } from 'node:async_hooks';

/** Desde dónde llega la petición en curso, para reconocer cada sesión. */
export const clientContext = new AsyncLocalStorage<{ userAgent: string | null; ip: string | null }>();
