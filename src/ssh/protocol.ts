import { TICKET_RE, TICKET_SUBPROTOCOL_PREFIX } from '../terminal/protocol';

/** Sub-protocol of the edge SSH WebSocket (`wss://…/v1/ssh`): raw SSH bytes in binary messages, no framing. */
export const SSH_SUBPROTOCOL = 'hb.ssh.v1';

/** The two `Sec-WebSocket-Protocol` values. Throws on a malformed ticket (the edge would refuse it). */
export function sshSubprotocols(ticket: string): [string, string] {
  if (!TICKET_RE.test(ticket)) throw new RangeError('malformed ssh ticket');
  return [SSH_SUBPROTOCOL, `${TICKET_SUBPROTOCOL_PREFIX}${ticket}`];
}
