import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type * as Query from "../Query.js";
import { beforeUse } from "./mountPolicy.js";
import { type ClientState, StateAtom } from "./runtime.js";

// The registry throws once its client is disposed.
const liveState = (
	registry: AtomRegistry.AtomRegistry,
): ClientState | undefined => {
	try {
		const state = registry.get(StateAtom);
		return state.disposed ? undefined : state;
	} catch {
		return undefined;
	}
};

// What a component does as it mounts: the mount policy, then a
// subscription.
const use = <A, E>(
	registry: AtomRegistry.AtomRegistry,
	query: Query.Query<A, E>,
	listener: (result: AsyncResult.AsyncResult<A, E>) => void,
): (() => void) => {
	beforeUse(registry, query);
	return registry.subscribe(query, listener, { immediate: true });
};

/** Keeps `query` in use until the scope closes, as a mounted component does. */
export const mount = <A, E>(
	registry: AtomRegistry.AtomRegistry,
	query: Query.Query<A, E>,
): Effect.Effect<void, never, Scope.Scope> =>
	Effect.acquireRelease(
		Effect.sync(() =>
			liveState(registry) === undefined
				? undefined
				: use(registry, query, () => {}),
		),
		(release) => Effect.sync(() => release?.()),
	);

/**
 * `query`'s result, then each change, while the stream runs. It ends when
 * the client is disposed, as nothing changes after that.
 */
export const results = <A, E>(
	registry: AtomRegistry.AtomRegistry,
	query: Query.Query<A, E>,
): Stream.Stream<AsyncResult.AsyncResult<A, E>> =>
	Stream.callback<AsyncResult.AsyncResult<A, E>>((queue) =>
		Effect.suspend(() => {
			const state = liveState(registry);
			if (state === undefined) {
				Queue.endUnsafe(queue);
				return Effect.void;
			}
			const end = () => Queue.endUnsafe(queue);
			return Effect.acquireRelease(
				Effect.sync(() => {
					const unsubscribe = use(registry, query, (result) =>
						Queue.offerUnsafe(queue, result),
					);
					state.onDispose.add(end);
					return unsubscribe;
				}),
				(unsubscribe) =>
					Effect.sync(() => {
						state.onDispose.delete(end);
						unsubscribe();
					}),
			);
		}),
	);
