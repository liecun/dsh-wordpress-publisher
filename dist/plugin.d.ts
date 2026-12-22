/**
 * DeepSeek Harness Host entry for @liehong/dsh-wordpress-publisher.
 *
 * The four public tools keep their historical names and now share one optional
 * `siteId` selector. Tool handlers delegate site selection, credential refs,
 * draft defaults, idempotency and adapter dispatch to PublisherRuntime.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
export type { Config, PublishStatus } from './config.js';
export declare const name = "wordpress-publisher";
export declare const inject: string[];
export declare function apply(ctx: Context, config?: Config): void;
