import { EventEmitter } from 'node:events';

export interface RealtimeEvent {
  type:
    | 'approval_requested'
    | 'approval_decided'
    | 'security_alert'
    | 'task_progress'
    | 'kill_switch';
  userId: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export class RealtimeEventBus {
  private emitter = new EventEmitter();

  publish(event: Omit<RealtimeEvent, 'timestamp'>): void {
    const full: RealtimeEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    };
    this.emitter.emit(`user:${event.userId}`, full);
  }

  subscribe(userId: string, handler: (event: RealtimeEvent) => void): () => void {
    const channel = `user:${userId}`;
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }
}
