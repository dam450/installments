import { toNextJsHandler } from 'better-auth/next-js';
import { obterAuth } from '../../../../server/runtime.ts';

export const dynamic = 'force-dynamic';

function encaminhar(request: Request): Promise<Response> {
  return toNextJsHandler(obterAuth()).GET(request);
}

export {
  encaminhar as GET,
  encaminhar as POST,
  encaminhar as PATCH,
  encaminhar as PUT,
  encaminhar as DELETE,
};
