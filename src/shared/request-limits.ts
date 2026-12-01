import {ForgeError} from './errors.ts';

const MAX_REQUEST_BODY_MIB = 2;
export const MAX_REQUEST_BODY_BYTES = MAX_REQUEST_BODY_MIB * 1024 * 1024;

export function requestBodyTooLarge(): ForgeError {
  return new ForgeError(
    'PAYLOAD_TOO_LARGE',
    `Request body exceeds the ${MAX_REQUEST_BODY_MIB} MiB limit`,
    413,
    {limitBytes: MAX_REQUEST_BODY_BYTES},
  );
}
