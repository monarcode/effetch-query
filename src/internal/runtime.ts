import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Reactivity from "effect/reactivity/Reactivity";

import type { Query } from "../Query.js";
import type * as QueryClient from "../QueryClient.js";
import type { Signals } from "../Signals.js";
import type { Ages } from "./ages.js";
import type { EntityDefinition } from "./entity.js";
import { type Activity, type CacheEvent, makeActivity } from "./events.js";
import type { PushLog } from "./live.js";

/**
 * Entity sync after a fetch (DESIGN.md §4.15): writes the fetched copies
 * over older ones in other queries, and gives back the value with any newer
 * copy those hold. `reads` are what the fetch's attempts returned, each with
 * when it started (`ClientState.clock`): none for a value the server sent.
 * `generation` is the fetch atom's. `QueryClient.make` passes it in, so the
 * query atom doesn't import the entity code.
 */
export type SyncFetched = <A>(
	registry: AtomRegistry.AtomRegistry,
	query: Query<A, any>,
	value: A,
	fetch: {
		readonly reads: ReadonlyArray<{
			readonly result: unknown;
			readonly start: number;
		}>;
		readonly generation: number;
		/** The queries whose syncs led to this fetch (`ClientState.syncCauses`). */
		readonly causes: ReadonlySet<Query<any, any>> | undefined;
	},
) => Effect.Effect<A>;

/**
 * Dates as new the synced entities' copies a write put in a query, those
 * not in `before`, for entity sync (DESIGN.md §4.15). Returns how to put
 * their ages back, for the write's undo.
 */
export type StampWritten = (
	registry: AtomRegistry.AtomRegistry,
	query: Query<any, any>,
	before: Option.Option<unknown>,
	after: unknown,
) => () => void;

/** What `QueryClient.make` stores for queries and mutations to read at run time. */
export interface Config {
	readonly signals: Signals | undefined;
	readonly queries: QueryClient.QueriesOptions;
	readonly mutations: QueryClient.MutationsOptions;
	/** The entities kept in sync, from `entities.sync`. */
	readonly entities: ReadonlyArray<EntityDefinition<any, any>>;
	/** Set when `entities` isn't empty. */
	readonly syncFetched: SyncFetched | undefined;
	/** Set when `entities` isn't empty. */
	readonly stampWritten: StampWritten | undefined;
}

const defaultConfig: Config = {
	signals: undefined,
	queries: {},
	mutations: {},
	entities: [],
	syncFetched: undefined,
	stampWritten: undefined,
};

/** A client's own mutable state. It lives in the client's registry. */
export interface ClientState {
	/** The queries that have a node in the registry (see `cache.ts`). */
	readonly index: Set<Query<any, any>>;
	/** Listeners on the cache event channel (see `events.ts`). */
	readonly listeners: Set<(event: CacheEvent) => void>;
	/** Fetches, hooks and mutation runs in flight, which `dispose()` interrupts and waits for. */
	readonly fibers: Set<Fiber.Fiber<unknown, unknown>>;
	/** Set when `dispose()` starts. The registry throws once it's disposed. */
	disposed: boolean;
	/** What suspended readers wait on, one per query (see `suspense.ts`). */
	readonly suspensions: Map<Query<any, any>, Promise<void>>;
	/** How many fetches have started, which orders them (see `queryUse.ts`). */
	fetchCount: number;
	/** Each query's latest fetch, by its place in `fetchCount`. */
	readonly fetchedAt: WeakMap<Query<any, any>, number>;
	/**
	 * How many Effects wait on each query's value (`fetchValue`): they get a
	 * failure themselves, so `FetchSettled` says so (see `events.ts`).
	 */
	readonly awaited: Map<Query<any, any>, number>;
	/**
	 * Results the server was still loading when it sent the cache, by hash:
	 * the query's next fetch waits for one instead of fetching (see
	 * `dehydrate.ts`).
	 */
	readonly streamed: Map<string, Promise<unknown>>;
	/**
	 * Values decoded from the registry's preload map, by the JSON they came
	 * from: React reads a query's server snapshot again and again while it
	 * hydrates, and needs one object each time (see `queryAtom.ts`).
	 */
	readonly preloads: WeakMap<
		object,
		Option.Option<AsyncResult.AsyncResult<any, any>>
	>;
	/** Run by `dispose()`: settles the promises `dehydrate` handed out. */
	readonly onDispose: Set<() => void>;
	/**
	 * How many times `clear` has dropped each query: an optimistic write's
	 * undo made before a clear does nothing (see `cache.ts`).
	 */
	readonly clears: WeakMap<Query<any, any>, number>;
	/** Fetches and mutation runs in progress (see `events.ts`). */
	readonly activity: Activity;
	/** How many mutation runs have started, which numbers them. */
	runCount: number;
	/**
	 * Results whose value isn't their query's own: what a query showed from
	 * its `placeholder` (a value, but not one to wait for, derive from or
	 * keep; see `queryAtom.ts`), and readers' copies of a borrowed value
	 * (`queryUse.ts`): a selection or a settled copy of a placeholder, and
	 * the success `keepPrevious` keeps from another query. Only readers make
	 * those copies, so the core's own checks never see them.
	 */
	readonly placeholders: WeakSet<AsyncResult.AsyncResult<any, any>>;
	/** Each live query's pushes, while a fetch or an undo may need them (see `live.ts`). */
	readonly pushes: WeakMap<Query<any, any>, PushLog>;
	/** How new each query's copies of synced entities are (see `ages.ts`). */
	readonly ages: WeakMap<Query<any, any>, Ages>;
	/** Orders fetch attempts and writes, for those ages. */
	clock: number;
	/**
	 * The queries whose syncs wrote a query each query reads, so led to its
	 * next fetch, which takes them when it starts: its sync leaves alone the
	 * queries they read (see `entitySync.ts`). A fetch that fails takes them
	 * all the same, so they never reach a later one.
	 */
	readonly syncCauses: WeakMap<Query<any, any>, ReadonlySet<Query<any, any>>>;
}

export const makeClientState = (): ClientState => ({
	index: new Set(),
	listeners: new Set(),
	fibers: new Set(),
	disposed: false,
	clears: new WeakMap(),
	suspensions: new Map(),
	fetchCount: 0,
	fetchedAt: new WeakMap(),
	awaited: new Map(),
	streamed: new Map(),
	preloads: new WeakMap(),
	onDispose: new Set(),
	activity: makeActivity(),
	runCount: 0,
	placeholders: new WeakSet(),
	pushes: new WeakMap(),
	ages: new WeakMap(),
	clock: 0,
	syncCauses: new WeakMap(),
});

/** Adds a fiber to the ones `dispose()` interrupts, until it ends. */
export const track = (
	state: ClientState,
	fiber: Fiber.Fiber<unknown, unknown>,
): void => {
	state.fibers.add(fiber);
	fiber.addObserver(() => {
		state.fibers.delete(fiber);
	});
};

/**
 * Refreshes an atom whose value lives outside the registry, if it has a
 * node: refreshing one with none would create a node that's never swept.
 */
export const refreshIfBuilt = (
	registry: AtomRegistry.AtomRegistry,
	atom: Atom.Atom<unknown>,
): void => {
	if (registry.getNodes().has(atom)) {
		registry.refresh(atom);
	}
};

/** Reads the registry from an atom read that's only given `get`. */
export const RegistryAtom = Atom.readable((get) => get.registry);

/** The defect an atom dies with when it's read in a registry no client made. */
export class MissingQueryClient extends Data.TaggedError("MissingQueryClient")<{
	readonly message: string;
}> {}

const missingClient: Effect.Effect<Context.Context<QueryClient.Requirements>> =
	Effect.suspend(() =>
		Effect.die(
			new MissingQueryClient({
				message:
					"No QueryClient: this atom was read in a registry that no QueryClient created. Read it through queryClient.registry (with React, wrap the app in <QueryProvider client={queryClient}>).",
			}),
		),
	);

// The injected atoms must be keep-alive: a registry applies its initial values
// when it's created, so a node removed while unused would lose its value. They
// are definitions only; each client's values live in its own registry.
// The client's services: its runtime's context, built on first use.
const ContextAtom = Atom.keepAlive(Atom.readable(() => missingClient));
const MemoMapAtom = Atom.keepAlive(
	Atom.readable(() => Layer.makeMemoMapUnsafe()),
);
export const ConfigAtom = Atom.keepAlive(Atom.readable(() => defaultConfig));
export const StateAtom = Atom.keepAlive(Atom.readable(makeClientState));

const initialValue = <A>(atom: Atom.Atom<A>, value: A) =>
	[atom, value] as const;

/** The values `QueryClient.make` injects into its registry. */
export const initialValues = (input: {
	readonly context: Effect.Effect<Context.Context<QueryClient.Requirements>>;
	readonly memoMap: Layer.MemoMap;
	readonly state: ClientState;
	readonly options: QueryClient.CommonOptions;
	readonly entities: ReadonlyArray<EntityDefinition<any, any>>;
	readonly syncFetched: SyncFetched;
	readonly stampWritten: StampWritten;
}): ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]> => [
	initialValue(ContextAtom, input.context),
	initialValue(MemoMapAtom, input.memoMap),
	initialValue(ConfigAtom, {
		signals: input.options.signals,
		queries: input.options.queries ?? {},
		mutations: input.options.mutations ?? {},
		entities: input.entities,
		syncFetched: input.entities.length === 0 ? undefined : input.syncFetched,
		stampWritten:
			input.entities.length === 0 ? undefined : input.stampWritten,
	}),
	initialValue(StateAtom, input.state),
];

/**
 * The client's `Reactivity`. Built with the client's memo map, it's the
 * instance `client.runPromise` provides, so queries hear its invalidations.
 */
export const ReactivityAtom = Atom.keepAlive(
	Atom.make((get) =>
		Effect.flatMap(Effect.scope, (scope) =>
			Layer.buildWithMemoMap(Reactivity.layer, get(MemoMapAtom), scope),
		).pipe(Effect.map(Context.get(Reactivity.Reactivity))),
	),
);

/**
 * Starts an Effect with the client's services, outside any atom, and tracks
 * it. Mutation runs start here: they outlive the atoms that show them.
 */
export const forkWithClient = <A, E>(
	registry: AtomRegistry.AtomRegistry,
	effect: Effect.Effect<A, E, QueryClient.Requirements>,
): Fiber.Fiber<A, E> => {
	const state = registry.get(StateAtom);
	const fiber = Effect.runFork(
		Effect.flatMap(registry.get(ContextAtom), (context) =>
			Effect.provideContext(effect, context),
		),
	);
	track(state, fiber);
	return fiber;
};

/** The one atom runtime every query runs on. */
export const runtime: Atom.AtomRuntime<QueryClient.Requirements> = Atom.context(
	{ memoMap: MemoMapAtom },
)((get) => Layer.effectContext(get(ContextAtom)));
