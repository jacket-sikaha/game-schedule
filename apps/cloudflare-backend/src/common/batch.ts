/**
 * 批量请求工具：并发受控、可选重试、失败隔离。
 *
 * 约定：
 * - mapper 抛错 = 这次请求失败；
 * - mapper 返回 null 之类的值 = 业务上跳过（例如没有解析出活动时间），不算失败；
 * - 部分失败只记日志并返回成功的部分；
 * - 全部失败时抛出第一个错误，保留原始 status（例如 504）。
 */
export interface BatchFailure<T> {
	item: T;
	error: unknown;
}

export interface BatchResult<R, T> {
	values: R[];
	failures: BatchFailure<T>[];
}

export interface BatchOptions<T, R> {
	items: readonly T[];
	/** 同时进行的最大请求数。 */
	concurrency: number;
	mapper: (item: T) => Promise<R>;
	/** 失败后等待多久重试一次；不传表示不重试。 */
	retryDelayMs?: number;
	/** 日志前缀，例如 'FGO' / 'Umamusume'。 */
	label?: string;
	/** 从 item 提取用于日志的标识。 */
	idOf?: (item: T) => string | number;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const runBatch = async <T, R>(options: BatchOptions<T, R>): Promise<BatchResult<R, T>> => {
	const { items, concurrency, mapper, retryDelayMs, label, idOf } = options;
	const outcomes = new Array<{ ok: true; value: R } | { ok: false; error: unknown }>(items.length);
	let cursor = 0;

	const worker = async () => {
		while (cursor < items.length) {
			const index = cursor;
			cursor += 1;
			const item = items[index];
			try {
				outcomes[index] = { ok: true, value: await mapper(item) };
				continue;
			} catch (firstError) {
				if (retryDelayMs === undefined) {
					outcomes[index] = { ok: false, error: firstError };
					continue;
				}
			}

			await delay(retryDelayMs as number);
			try {
				outcomes[index] = { ok: true, value: await mapper(item) };
			} catch (error) {
				outcomes[index] = { ok: false, error };
			}
		}
	};

	const workers = Math.max(1, Math.min(concurrency, items.length));
	await Promise.all(Array.from({ length: workers }, worker));

	const values: R[] = [];
	const failures: BatchFailure<T>[] = [];
	outcomes.forEach((outcome, index) => {
		if (outcome.ok) values.push(outcome.value);
		else failures.push({ item: items[index], error: outcome.error });
	});

	if (failures.length > 0 && label) {
		const ids = idOf ? failures.map((failure) => idOf(failure.item)).join(', ') : '';
		console.warn(
			`${label}: ${failures.length}/${items.length} requests failed${ids ? ` (ids: ${ids})` : ''}`,
		);
	}

	if (values.length === 0 && failures.length > 0) {
		throw failures[0].error;
	}

	return { values, failures };
};
