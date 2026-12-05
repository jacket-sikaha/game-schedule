import { env } from 'cloudflare:workers';
import Redis from 'ioredis';

const REDIS_HOST = 'redis-19292.crce178.ap-east-1-1.ec2.cloud.redislabs.com';
const REDIS_PORT = 19292;

/**
 * 一个 isolate 内只建一次连接。
 *
 * 旧实现每个请求 new 一个 client、finally 里 disconnect：
 * 跨洲（Worker 在 AMS/PHX，Redis 在 ap-east-1）一次 TCP+TLS+AUTH 要 1.7–1.9s，
 * 而复用连接后单条命令只要 ~0.19s。
 */
let client: Redis | null = null;
/** 连接彻底失败后冷却一段时间，避免每个请求都重新触发一轮重连。 */
let retryAfter = 0;
const FAILURE_COOLDOWN_MS = 30_000;
const MAX_RECONNECT_ATTEMPTS = 5;

const createClient = () => {
	const instance = new Redis({
		username: 'default',
		password: env.REDIS_PASSWD,
		host: REDIS_HOST,
		port: REDIS_PORT,
		connectTimeout: 1500,
		// 单条命令的上限；外层还会再 race 一次，双重保险
		commandTimeout: 800,
		// 连接不可用时立即失败，不把请求挂在离线队列里等握手
		enableOfflineQueue: false,
		maxRetriesPerRequest: 0,
		autoResendUnfulfilledCommands: false,
		retryStrategy(times) {
			// 不做无限重连：失败够多次就结束，冷却期内直接走上游
			if (times > MAX_RECONNECT_ATTEMPTS) return null;
			return Math.min(times * 100, 1000);
		},
		reconnectOnError: () => false,
	});

	// 必须挂 error 监听：ioredis 的 'error' 事件没有监听者时会在 Workers 里
	// 变成未捕获异常，直接把请求打成 500。
	instance.on('error', (error) => {
		console.warn('Redis client error:', error?.message ?? error);
	});
	instance.on('end', () => {
		// 连接被关闭（重试耗尽或网络中断）：清空并进入冷却，后续请求直接走上游
		retryAfter = Date.now() + FAILURE_COOLDOWN_MS;
		client = null;
	});

	return instance;
};

/** 拿共享客户端；冷却中返回 null，调用方应直接当作缓存未命中。 */
export const getRedisClient = (): Redis | null => {
	if (Date.now() < retryAfter) return null;
	if (client && client.status !== 'end') return client;

	client = createClient();
	return client;
};

/** 仅供测试/显式重置使用；生产请求链路里不再每请求 disconnect。 */
export const resetRedisClient = () => {
	client?.disconnect();
	client = null;
	retryAfter = 0;
};
