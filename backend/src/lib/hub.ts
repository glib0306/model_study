import { EventEmitter } from 'events';

/**
 * In-process event bus. Jobs, monitoring and deployments publish here; the
 * WebSocket server forwards each event to connected clients that may see it.
 */
export interface HubEvent {
  type: string;
  /** Permission a client needs to receive this event; undefined means any signed-in user. */
  permission?: string;
  /** If set, only this user receives it (unless they also hold `permission`). */
  userId?: number | null;
  data: unknown;
}

export class Hub extends EventEmitter {
  publish(e: HubEvent): void {
    this.emit('event', e);
  }
}
