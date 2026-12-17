// Every interaction with a device is bounded in time. A timeout is a result,
// not an exception: callers report what they got and carry on.

export function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTimeout(promise, ms) {
	let timer;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve({ ok: false, timedOut: true }), ms);
	});
	try {
		return await Promise.race([
			promise.then(
				(value) => ({ ok: true, value }),
				(error) => ({ ok: false, error }),
			),
			timeout,
		]);
	} finally {
		clearTimeout(timer);
	}
}
