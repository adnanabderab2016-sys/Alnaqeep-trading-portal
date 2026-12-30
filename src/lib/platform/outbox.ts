/**
 * واجهة العميل لصندوق الأحداث الموحّد.
 *
 * لا يستدعي المتصفح RPCs ذات صلاحية service_role مباشرة. تمر عمليات
 * السحب والتأكيد والتعافي والإحصاءات عبر Server Functions محمية بالتحقق
 * من جلسة المستخدم وصفة الموظف.
 */
import {
  drainOutboxQueue,
  recoverOutboxEvents,
  readOutboxStats,
} from "./outbox.functions";
import type { QueueName } from "./queues";

export interface OutboxEvent {
  id: string;
  event_key: string;
  queue: QueueName;
  topic: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export type ConsumerHandler = (event: OutboxEvent, signal: AbortSignal) => Promise<void>;

export interface Consumer {
  name: string;
  topics: string[];
  handle: ConsumerHandler;
}

const consumers = new Map<string, Consumer>();

export function registerConsumer(consumer: Consumer): void {
  consumers.set(consumer.name, consumer);
}

export function consumersFor(topic: string): Consumer[] {
  return Array.from(consumers.values()).filter((consumer) =>
    consumer.topics.some((topicPattern) =>
      topicPattern.endsWith("*")
        ? topic.startsWith(topicPattern.slice(0, -1))
        : topicPattern === topic,
    ),
  );
}

/** للاختبارات فقط. */
export function _resetConsumers(): void {
  consumers.clear();
}

export interface DrainResult {
  claimed: number;
  processed: number;
  duplicates: number;
  retried: number;
  dead: number;
}

/** طلب دورة معالجة خادمية؛ لا تنفّذ RPCs مميزة من المتصفح. */
export async function drainQueue(
  queue: QueueName,
  _opts: { worker?: string } = {},
): Promise<DrainResult> {
  return drainOutboxQueue({ data: { queue } }) as Promise<DrainResult>;
}

/** تعافي الأحداث العالقة — خادمي ومقيد بصفة الموظف. */
export async function recoverStuckEvents(): Promise<{ recovered: number; dead: number }> {
  return recoverOutboxEvents();
}

export interface QueueStatRow {
  queue: QueueName;
  status: "pending" | "processing" | "done" | "dead";
  count: number;
  oldest: string | null;
}

export async function queueStats(): Promise<QueueStatRow[]> {
  return readOutboxStats();
}
