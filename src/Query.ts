import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as Reactivity from "effect/reactivity/Reactivity";
import type * as Schedule from "effect/Schedule";
import type * as EffectSchema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as cache from "./internal/cache.js";
import { makeCodec } from "./internal/hydration.js";
import { type GroupTypeId, makeGroup } from "./internal/keyIndex.js";
import * as optimistic from "./internal/optimistic.js";
import * as internal from "./internal/queryAtom.js";
import * as targets from "./internal/targets.js";
import * as watch from "./internal/watch.js";
import { KeyHoldsTargetError } from "./KeyHoldsTargetError.js";
import * as QueryClient from "./QueryClient.js";

export { KeyHoldsTargetError };

/**
 * Identifies a query in the cache. Keys are hierarchical arrays: each segment
 * is compared with `Equal.equals`, so plain objects and arrays match by
 * structure, and a key matches every longer key it is a prefix of (see
 * {@link Target}).
 *
 * Keep keys JSON-compatible (strings, numbers, booleans, `null`, and arrays
 * and plain objects of them): with server rendering, they're sent to the
 * browser to find each query again.
 *
 * @example
 * ```ts
 * import { Query } from "@monarcode/effetch-query";
 *
 * const key: Query.Key = ["todos", "detail", 1];
 * ```
 *
 * @since 0.1.0
 */
export type Key = ReadonlyArray<unknown>;

/**
 * The type of {@link TypeId}, the property that marks a {@link Query}.
 *
 * @example
 * ```ts
 * import { Query } from "@monarcode/effetch-query";
 *
 * export const id: Query.TypeId = Query.TypeId;
 * ```
 *
 * @since 0.1.0
 */
export type TypeId = internal.QueryTypeId;

/**
 * The property that marks a {@link Query}, so it can be told apart from other
 * atoms.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const me = Query.make({ key: ["me"], run: Effect.succeed("Ada") });
 *
 * console.log(Query.TypeId in me); // true
 * ```
 *
 * @see {@link isQuery} to check a value
 *
 * @since 0.1.0
 */
export const TypeId: TypeId = internal.QueryTypeId;

/**
 * Checks whether a value is a {@link Query}, as opposed to another atom or
 * value.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as Atom from "effect/reactivity/Atom";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const me = Query.make({ key: ["me"], run: Effect.succeed("Ada") });
 *
 * Query.isQuery(me); // true
 * Query.isQuery(Atom.make(0)); // false
 * ```
 *
 * @since 0.1.0
 */
export const isQuery: (value: unknown) => value is Query<unknown, unknown> =
	internal.isQuery;

/**
 * A cached query: an atom whose value is the query's `AsyncResult`, with a
 * key. Create one with {@link make}, or one per argument with {@link family}.
 *
 * Because it's an atom, it works with `@effect/atom-react`'s hooks,
 * `Atom.map` and the rest of `effect/reactivity`. Writing to it shows the
 * written value until a fetch that settles after the write. Prefer
 * {@link set}: on a query that isn't cached, a plain atom write (such as
 * `registry.set` or `useAtomSet`) is kept but the query still fetches when
 * it's first read, while {@link set} caches the value without fetching.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as AsyncResult from "effect/reactivity/AsyncResult";
 * import * as Atom from "effect/reactivity/Atom";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const todos = Query.make({
 *   key: ["todos"],
 *   run: Effect.succeed<ReadonlyArray<string>>(["Buy milk"]),
 * });
 *
 * // Derive from it like any atom.
 * export const count = Atom.map(todos, AsyncResult.map((list) => list.length));
 * ```
 *
 * @since 0.1.0
 */
export interface Query<A, E> extends Atom.Writable<
	AsyncResult.AsyncResult<A, E>,
	A
> {
	/** Marks the atom as a query. */
	readonly [TypeId]: TypeId;
	/**
	 * The query's key; for a family's member, the family's key with its
	 * argument appended.
	 */
	readonly key: Key;
}

/**
 * Makes one {@link Query} per argument. Calling it with arguments that are
 * `Equal.equals` (plain objects and arrays compare by structure) returns the
 * same query, whose key is the family's key with the argument appended.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const todo: Query.Family<number, string, never> = Query.family({
 *   key: ["todos", "detail"],
 *   run: (id: number) => Effect.succeed(`Todo ${id}`),
 * });
 *
 * todo(1).key; // ["todos", "detail", 1]
 * ```
 *
 * @since 0.1.0
 */
export interface Family<Args, A, E> {
	(args: Args): Query<A, E>;
	/** The key every member's key starts with. */
	readonly key: Key;
}

/**
 * What {@link invalidate}, {@link refetch}, {@link reset} and {@link clear}
 * act on: a {@link Query} (that key only), a {@link Family} (every query
 * whose key starts with the family's, its members included; an Effetch
 * endpoint matches only its own queries), a {@link Key} (every query whose
 * key starts with it, so `[]` matches every query), or a {@link Group} of
 * these (every query one of them matches).
 *
 * An array of queries is a key, not a group, and as a key it would match
 * nothing: `[wallet, transactions]` fails with a {@link KeyHoldsTargetError}
 * defect instead. Combine targets with {@link group}.
 *
 * @example
 * ```ts
 * import { Query } from "@monarcode/effetch-query";
 *
 * // Every query under "todos": lists, details, …
 * export const everyTodo: Query.Target = ["todos"];
 * ```
 *
 * @since 0.1.0
 */
export type Target =
	// A query is written with its value, so `Query<never, E>` (one that never
	// succeeds) isn't a `Query<any, any>`: `any` doesn't extend `never`.
	| Query<any, any>
	| Query<never, any>
	| Family<any, any, any>
	| Family<any, never, any>
	| Key
	| Group;

/**
 * Several targets as one, made by {@link group}: it matches every query one
 * of its targets matches, each once. Use it to act on unrelated queries
 * together, such as a screen's pull to refresh.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const wallet = Query.make({ key: ["wallet"], run: Effect.succeed(100) });
 * const transactions = Query.make({ key: ["transactions"], run: Effect.succeed([]) });
 *
 * export const home: Query.Group = Query.group(wallet, transactions);
 * home.targets; // [wallet, transactions]
 * ```
 *
 * @since 0.1.0
 */
export interface Group {
	/** Marks a group. */
	readonly [GroupTypeId]: GroupTypeId;
	/** Its targets, with any group given to {@link group} replaced by its own. */
	readonly targets: ReadonlyArray<Target>;
}

/**
 * The targets {@link group} takes: any {@link Target}, except an array that
 * holds a query, a family or a group. Such an array is a {@link Key}, whose
 * segments are compared with the query keys, so it would match nothing: the
 * targets were meant to be passed one by one.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const wallet = Query.make({ key: ["wallet"], run: Effect.succeed(100) });
 *
 * export const ok: Query.GroupTargets<[typeof wallet, ["promos"]]> = [
 *   wallet,
 *   ["promos"],
 * ];
 * // Query.GroupTargets<[[typeof wallet]]> is [never]: pass `wallet` itself.
 * ```
 *
 * @since 0.1.0
 */
export type GroupTargets<Targets> = {
	readonly [K in keyof Targets]: Targets[K] extends ReadonlyArray<
		infer Segment
	>
		? [
				Extract<
					Segment,
					| Query<any, any>
					| Query<never, any>
					| Family<any, any, any>
					| Family<any, never, any>
					| Group
				>,
			] extends [never]
			? Targets[K]
			: never
		: Targets[K];
};

/**
 * What a query's `run` receives, for reading other queries: given to
 * {@link make}'s `run` and as the second argument of {@link family}'s.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const me = Query.make({ key: ["me"], run: Effect.succeed({ id: 7 }) });
 *
 * export const myTodos = Query.make({
 *   key: ["todos", "mine"],
 *   run: (ctx: Query.RunContext) =>
 *     Effect.map(ctx.result(me), (user) => [`Todo for ${user.id}`]),
 * });
 * ```
 *
 * @since 0.1.0
 */
export interface RunContext {
	/**
	 * Reads another query's value and makes this query depend on it: this
	 * query refetches when that query's value or failure changes, as when a
	 * refetch of it settles or it's written, but not while a refetch of it
	 * runs. Waits while it has no value yet, and fails if it failed.
	 */
	readonly result: <A, E>(query: Query<A, E>) => Effect.Effect<A, E>;
}

/**
 * The options every query takes besides `key` and `run`, in
 * {@link MakeOptions} and {@link FamilyOptions}. Each one a query sets
 * overrides the client's `queries.defaults`
 * ({@link QueryClient.QueryDefaults}).
 *
 * @example
 * ```ts
 * import type { Query } from "@monarcode/effetch-query";
 *
 * export const options: Query.Options<never> = {
 *   staleTime: "1 minute",
 *   gcTime: "10 minutes",
 *   reactivityKeys: ["todos"],
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface Options<E> extends QueryClient.QueryDefaults<E> {
	/**
	 * How long a query nothing uses stays cached. Default: 5 minutes. Like
	 * `reactivityKeys` and `entities`, it has no client-wide default.
	 */
	readonly gcTime?: Duration.Input | undefined;
	/**
	 * The `Reactivity` keys that refetch this query when invalidated, for
	 * Effect code that publishes them (Effect's SQL clients do). Run
	 * `Reactivity.invalidate` through the client, as
	 * {@link QueryClient.QueryClient.runPromise} does, to reach it. Default:
	 * none.
	 */
	readonly reactivityKeys?: Reactivity.KeysInput | undefined;
	/**
	 * How this query takes part in the client's entity sync
	 * ({@link QueryClient.EntitiesOptions.sync}). Default: it does, if it
	 * has a `schema`.
	 */
	readonly entities?: EntitiesOptions | undefined;
}

/**
 * A query's `entities` option ({@link Options}): whether the client's entity
 * sync ({@link QueryClient.EntitiesOptions.sync}) reads this query's copies
 * and writes over them.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as Schema from "effect/Schema";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const Summary = Schema.Struct({ id: Schema.String, status: Schema.String });
 *
 * // A partial view: its copies neither update nor overwrite the full ones.
 * export const summaries = Query.make({
 *   key: ["transactions", "summaries"],
 *   run: Effect.succeed([{ id: "t1", status: "Pending" }]),
 *   schema: { success: Schema.Array(Summary) },
 *   entities: { sync: false },
 * });
 * ```
 *
 * @since 0.1.0
 */
export interface EntitiesOptions {
	/**
	 * If false, entity sync leaves this query out both ways: a fetch of it
	 * updates no other query, and no other query's fetch updates it. For a
	 * deliberately partial view whose copies shouldn't overwrite fuller
	 * ones. `Entity` writes reach it as before. Default: `true`.
	 */
	readonly sync?: boolean | undefined;
}

/**
 * How a query's value is sent from the server to the browser, for server
 * rendering: Schemas for its value and, to send failures too, its error.
 * Only queries with one are sent ({@link QueryClient.dehydrate}); the rest
 * fetch in the browser. Pass the schemas themselves: the JSON codec is
 * derived from each (`Schema.toCodecJson`), so each must encode to JSON and
 * need no services.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema";
 *
 * import type { Query } from "@monarcode/effetch-query";
 *
 * const Todo = Schema.Struct({ id: Schema.Finite, title: Schema.String });
 *
 * export const schema: Query.Schema<ReadonlyArray<typeof Todo.Type>, never> = {
 *   success: Schema.Array(Todo),
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface Schema<A, E> {
	/** The value's schema. */
	readonly success: EffectSchema.Codec<A, unknown>;
	/** The error's schema, needed only to send failures. */
	readonly error?: EffectSchema.Codec<E, unknown> | undefined;
}

/**
 * Options for {@link make}.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import type { Query } from "@monarcode/effetch-query";
 *
 * export const options: Query.MakeOptions<string, never> = {
 *   key: ["session", "me"],
 *   run: Effect.succeed("Ada"),
 *   staleTime: "5 minutes",
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface MakeOptions<A, E> extends Options<E> {
	/** The query's key. */
	readonly key: Key;
	/**
	 * Fetches the value: an Effect, or a function of a {@link RunContext}
	 * for queries that read other queries. It runs with your services and
	 * the client, and its `Scope` closes when the fetch settles.
	 */
	readonly run:
		| Effect.Effect<A, E, QueryClient.Requirements | Scope.Scope>
		| ((
				ctx: RunContext,
		  ) => Effect.Effect<A, E, QueryClient.Requirements | Scope.Scope>);
	/** How the value crosses from server to browser; without one, it fetches in the browser. */
	readonly schema?: Schema<A, E> | undefined;
	/**
	 * A value to show until the query has one, such as an item from a list
	 * already cached: an Effect that returns `Option.some(value)`, or
	 * `Option.none()` for nothing. It runs with your services and the client,
	 * when the query is read with no value, and its value shows as a waiting
	 * `Success` until the first fetch settles. If that fetch fails, the
	 * failure shows.
	 *
	 * It's never cached: {@link get}, {@link update}, {@link fetch} and
	 * {@link QueryClient.dehydrate} don't see it, a query that reads this one
	 * through `ctx.result` waits for the fetch, a suspense reader shows it
	 * without suspending, and a server render doesn't show it. Run it
	 * synchronously, reading the cache with {@link get}: an asynchronous one
	 * shows once it's done, if the fetch hasn't settled first, though not to
	 * a suspense reader already suspended, which waits for the fetch. If it
	 * dies, the defect is logged with `Effect.logError` and nothing shows.
	 * Default: none.
	 */
	readonly placeholder?:
		| Effect.Effect<Option.Option<A>, never, QueryClient.Requirements>
		| undefined;
	/**
	 * The server pushes that keep the value up to date between fetches, such
	 * as a WebSocket's messages: a `Stream` of functions, each applied to the
	 * value as it arrives. It runs while the query is read, and stops about
	 * a second after its last reader leaves; the value stays cached for
	 * `gcTime`. {@link fetch} doesn't start it. An update that throws is
	 * logged with `Effect.logError` and skipped. If the stream fails, the
	 * error is logged and it starts again the next time the query is read
	 * after its readers leave: add `Stream.retry` to resubscribe sooner.
	 *
	 * A push keeps the value's age, so `staleTime` and the refetches it
	 * drives work as without one. A push that comes while a fetch is in
	 * progress is applied to its result too, and one that comes after an
	 * optimistic write is applied again if the write is undone, so make each
	 * update idempotent: an upsert or a removal by id, not a counter's
	 * increment. A push to a query with no value yet (or a failure) is kept
	 * only for a fetch in progress. Default: none.
	 *
	 * @see {@link stream} for a query whose value is a stream's latest element
	 */
	readonly live?:
		| Stream.Stream<(value: A) => A, unknown, QueryClient.Requirements>
		| undefined;
}

/**
 * Options for {@link family}.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import type { Query } from "@monarcode/effetch-query";
 *
 * export const options: Query.FamilyOptions<number, string, never> = {
 *   key: ["todos", "detail"],
 *   run: (id) => Effect.succeed(`Todo ${id}`),
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface FamilyOptions<Args, A, E> extends Options<E> {
	/** The family's key. Each member appends its argument. */
	readonly key: Key;
	/**
	 * Fetches one member's value from its argument. It runs with your
	 * services and the client, and its `Scope` closes when the fetch settles.
	 */
	readonly run: (
		args: Args,
		ctx: RunContext,
	) => Effect.Effect<A, E, QueryClient.Requirements | Scope.Scope>;
	/** How each member's value crosses from server to browser, as {@link MakeOptions.schema}. */
	readonly schema?: Schema<A, E> | undefined;
	/**
	 * A value to show for a member until it has one, from the member's
	 * argument, as {@link MakeOptions.placeholder}. Default: none.
	 */
	readonly placeholder?:
		| ((
				args: Args,
		  ) => Effect.Effect<Option.Option<A>, never, QueryClient.Requirements>)
		| undefined;
	/**
	 * The server pushes that keep a member's value up to date, from its
	 * argument, as {@link MakeOptions.live}. Default: none.
	 */
	readonly live?:
		| ((
				args: Args,
		  ) => Stream.Stream<(value: A) => A, unknown, QueryClient.Requirements>)
		| undefined;
}

/**
 * The options every stream query takes besides `key` and `run`, in
 * {@link MakeStreamOptions} and {@link StreamFamilyOptions}. A stream keeps
 * its query current, so it has no `staleTime`, and nothing refetches it on
 * focus, reconnect or an interval, nor when something starts using it,
 * except a failed one with `retryOnMount`.
 *
 * @example
 * ```ts
 * import * as Schedule from "effect/Schedule";
 *
 * import type { Query } from "@monarcode/effetch-query";
 *
 * export const options: Query.StreamOptions<never> = {
 *   gcTime: "1 minute",
 *   retry: Schedule.exponential("1 second"),
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface StreamOptions<E> {
	/** The time a query nothing uses stays cached, as {@link Options.gcTime}. Default: 5 minutes. */
	readonly gcTime?: Duration.Input | undefined;
	/**
	 * The schedule to resubscribe on after the stream fails, as
	 * `Stream.retry` takes it: the schedule starts over once an element comes
	 * through. Defects aren't retried. Default: the client's
	 * `queries.defaults.retry`, or none.
	 */
	readonly retry?: Schedule.Schedule<unknown, E> | undefined;
	/**
	 * If true, a query whose stream failed subscribes again when something
	 * starts using it. Default: the client's `queries.defaults.retryOnMount`,
	 * or `true`.
	 */
	readonly retryOnMount?: boolean | undefined;
	/** The `Reactivity` keys that resubscribe this query when invalidated, as {@link Options.reactivityKeys}. Default: none. */
	readonly reactivityKeys?: Reactivity.KeysInput | undefined;
}

/**
 * Options for {@link stream}.
 *
 * @example
 * ```ts
 * import * as Stream from "effect/Stream";
 *
 * import type { Query } from "@monarcode/effetch-query";
 *
 * export const options: Query.MakeStreamOptions<number, never> = {
 *   key: ["clock"],
 *   run: Stream.make(1, 2, 3),
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface MakeStreamOptions<A, E> extends StreamOptions<E> {
	/** The query's key. */
	readonly key: Key;
	/**
	 * The stream whose elements are the value: a `Stream`, or a function of
	 * a {@link RunContext} for streams that read other queries. It runs with
	 * your services and the client.
	 */
	readonly run:
		| Stream.Stream<A, E, QueryClient.Requirements>
		| ((ctx: RunContext) => Stream.Stream<A, E, QueryClient.Requirements>);
	/** The schemas that send the latest value from server to browser, as {@link MakeOptions.schema}. */
	readonly schema?: Schema<A, E> | undefined;
	/** A value to show until the first element, as {@link MakeOptions.placeholder}. Default: none. */
	readonly placeholder?:
		| Effect.Effect<Option.Option<A>, never, QueryClient.Requirements>
		| undefined;
}

/**
 * Options for {@link streamFamily}.
 *
 * @example
 * ```ts
 * import * as Stream from "effect/Stream";
 *
 * import type { Query } from "@monarcode/effetch-query";
 *
 * export const options: Query.StreamFamilyOptions<string, number, never> = {
 *   key: ["prices"],
 *   run: (symbol) => Stream.make(symbol.length),
 * };
 * ```
 *
 * @since 0.1.0
 */
export interface StreamFamilyOptions<Args, A, E> extends StreamOptions<E> {
	/** The family's key. Each member appends its argument. */
	readonly key: Key;
	/** The stream whose elements are one member's value, from its argument. */
	readonly run: (
		args: Args,
		ctx: RunContext,
	) => Stream.Stream<A, E, QueryClient.Requirements>;
	/** The schemas that send each member's latest value from server to browser, as {@link MakeOptions.schema}. */
	readonly schema?: Schema<A, E> | undefined;
	/** A value to show for a member until its first element, as {@link FamilyOptions.placeholder}. Default: none. */
	readonly placeholder?:
		| ((
				args: Args,
		  ) => Effect.Effect<Option.Option<A>, never, QueryClient.Requirements>)
		| undefined;
}

/**
 * Defines a query with no arguments. Nothing is fetched until it's used.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * export const me = Query.make({
 *   key: ["session", "me"],
 *   run: Effect.succeed({ id: 7, name: "Ada" }),
 * });
 * ```
 *
 * @see {@link family} for a query per argument
 *
 * @since 0.1.0
 */
export const make = <A, E>(options: MakeOptions<A, E>): Query<A, E> =>
	internal.makeQuery({
		key: options.key,
		fetch: internal.runOnce(internal.toRun(options.run)),
		options,
		hydration: options.schema && { codec: makeCodec(options.schema) },
		placeholder: options.placeholder,
		live: options.live && { _tag: "Updates", stream: options.live },
	});

/**
 * Defines a {@link Family}: one query per argument, each cached on its
 * own.
 *
 * Members are weakly held where the runtime has `WeakRef` and
 * `FinalizationRegistry`. Where `typeof FinalizationRegistry` is
 * `"undefined"`, as on React Native with a Hermes older than
 * 260318099.0.0, each distinct argument's query definition stays in memory for
 * the app's lifetime (about 2 KB each, measured on V8). Its cached value is
 * still dropped after `gcTime`, so this matters only for families with many
 * thousands of arguments over a session.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * interface ListParams {
 *   readonly limit: number;
 * }
 *
 * export const todos = Query.family({
 *   key: ["todos", "list"],
 *   run: (params: ListParams) =>
 *     Effect.succeed(Array.from({ length: params.limit }, (_, i) => i)),
 *   staleTime: "1 minute",
 * });
 *
 * todos({ limit: 20 }) === todos({ limit: 20 }); // true
 * ```
 *
 * @since 0.1.0
 */
export const family = <Args, A, E>(
	options: FamilyOptions<Args, A, E>,
): Family<Args, A, E> => {
	const hydration = options.schema && { codec: makeCodec(options.schema) };
	const self: Family<Args, A, E> = Object.assign(
		Atom.family((args: Args) =>
			internal.makeQuery({
				key: [...options.key, args],
				fetch: internal.runOnce((ctx) => options.run(args, ctx)),
				options,
				member: { family: self, args },
				hydration,
				placeholder: options.placeholder?.(args),
				live: options.live && {
					_tag: "Updates",
					stream: options.live(args),
				},
			}),
		),
		{ key: options.key },
	);
	return self;
};

/**
 * Defines a query whose value is the latest element of a `Stream`, such as
 * prices from a WebSocket or events from Server-Sent Events. Nothing runs
 * until it's used.
 *
 * - The stream runs while the query is read, and stops about a second
 *   after its last reader leaves; the value stays cached for `gcTime`, and
 *   the stream starts again for the next reader.
 * - Until the first element, the query is `Initial` and waiting, so a
 *   suspense reader suspends and {@link fetch} waits; after it, each
 *   element shows as a `Success` stamped with the time it came.
 * - {@link refetch}, {@link invalidate} and {@link reset} subscribe again;
 *   {@link clear} stops the stream until something asks for the query
 *   again.
 * - If the stream fails, it's resubscribed on `retry`; once that's done,
 *   the query shows the failure with the last element as its previous
 *   success. A stream that ends keeps its last element; one that ends with
 *   none fails with a `NoSuchElementError` defect.
 * - A server render shows only what's cached, and doesn't start it.
 *   {@link prefetch} on the server runs it to its first element, which
 *   {@link QueryClient.dehydrate} sends with a `schema`.
 *
 * @example
 * ```ts
 * import * as Schedule from "effect/Schedule";
 * import * as Stream from "effect/Stream";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * declare const ticks: Stream.Stream<number, Error>;
 *
 * export const price = Query.stream({
 *   key: ["price"],
 *   run: ticks,
 *   retry: Schedule.exponential("1 second"),
 * });
 * ```
 *
 * @see {@link streamFamily} for a stream query per argument
 * @see {@link MakeOptions.live} to keep a fetched value up to date with pushes
 *
 * @since 0.1.0
 */
export const stream = <A, E>(options: MakeStreamOptions<A, E>): Query<A, E> => {
	const { run } = options;
	return internal.makeQuery({
		key: options.key,
		options,
		hydration: options.schema && { codec: makeCodec(options.schema) },
		placeholder: options.placeholder,
		live: {
			_tag: "Stream",
			stream: typeof run === "function" ? run : () => run,
		},
	});
};

/**
 * Defines a {@link Family} of stream queries: one per argument, each with
 * its own stream, as {@link stream} makes one.
 *
 * @example
 * ```ts
 * import * as Stream from "effect/Stream";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * declare const ticks: (symbol: string) => Stream.Stream<number>;
 *
 * export const price = Query.streamFamily({
 *   key: ["price"],
 *   run: (symbol: string) => ticks(symbol),
 * });
 *
 * price("ACME").key; // ["price", "ACME"]
 * ```
 *
 * @since 0.1.0
 */
export const streamFamily = <Args, A, E>(
	options: StreamFamilyOptions<Args, A, E>,
): Family<Args, A, E> => {
	const hydration = options.schema && { codec: makeCodec(options.schema) };
	const self: Family<Args, A, E> = Object.assign(
		Atom.family((args: Args) =>
			internal.makeQuery({
				key: [...options.key, args],
				options,
				member: { family: self, args },
				hydration,
				placeholder: options.placeholder?.(args),
				live: {
					_tag: "Stream",
					stream: (ctx: RunContext) => options.run(args, ctx),
				},
			}),
		),
		{ key: options.key },
	);
	return self;
};

/**
 * Returns a query's value: the cached one if it's fresh (younger than
 * `staleTime`), otherwise the result of a new fetch. Joins a fetch already in
 * progress. Fails with the query's error, and dies on defects, as its own
 * Effect does. To read the cache without fetching, use {@link get}.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const me = Query.make({ key: ["me"], run: Effect.succeed("Ada") });
 *
 * export const greeting = Effect.map(Query.fetch(me), (name) => `Hi, ${name}`);
 * ```
 *
 * @see {@link prefetch} to warm the cache, ignoring the value and any failure
 *
 * @since 0.1.0
 */
export const fetch = <A, E>(
	query: Query<A, E>,
): Effect.Effect<A, E, QueryClient.QueryClient> =>
	QueryClient.QueryClient.use(({ registry }) =>
		cache.fetchValue(registry, query),
	);

/**
 * Fetches a query unless its value is fresh, like {@link fetch}, but never
 * fails: use it to warm the cache before the value is needed. Completes when
 * the fetch settles; a failure shows in the query's result instead.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const todos = Query.make({ key: ["todos"], run: Effect.succeed(["Buy milk"]) });
 *
 * export const onSignIn = Query.prefetch(todos);
 * ```
 *
 * @see {@link fetch} to get the value
 *
 * @since 0.1.0
 */
export const prefetch = <A, E>(
	query: Query<A, E>,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	Effect.asVoid(Effect.exit(fetch(query)));

/**
 * Returns a query's cached value, if it has one. Never fetches (use
 * {@link fetch} for that). A query whose last fetch failed still returns the
 * value it had before. Write it with {@link set} or {@link update}. Outside
 * Effect, read it with {@link QueryClient.get}.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * const todos = Query.make({ key: ["todos"], run: Effect.succeed(["Buy milk"]) });
 *
 * export const count = Effect.map(
 *   Query.get(todos),
 *   Option.match({ onNone: () => 0, onSome: (list) => list.length }),
 * );
 * ```
 *
 * @since 0.1.0
 */
export const get = <A, E>(
	query: Query<A, E>,
): Effect.Effect<Option.Option<A>, never, QueryClient.QueryClient> =>
	QueryClient.QueryClient.useSync((client) => QueryClient.get(client, query));

/**
 * Keeps a query in use until the scope closes, as a mounted component
 * does, for code outside a framework: a server, a worker, a test. It
 * fetches as it starts unless its value is fresh, and refetches a failure
 * (`refetchOnMount`, `retryOnMount`). While it's in use, it fetches as its
 * options say (`refetchInterval`, a stream query's stream, `live` pushes),
 * {@link invalidate} and {@link refetch} refetch it, and it isn't
 * collected after `gcTime`.
 *
 * Completes at once, without waiting for a fetch: to get the value,
 * {@link fetch} it after mounting. A {@link fetch} before mounting leaves
 * a value that's stale at once with the default `staleTime`, so mounting
 * fetches it again. Mounting a query twice keeps it in use until both
 * scopes close. Does nothing on a disposed client.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * declare const loadRates: Effect.Effect<ReadonlyMap<string, number>>;
 *
 * const rates = Query.make({
 *   key: ["rates"],
 *   run: loadRates,
 *   refetchInterval: "1 minute",
 * });
 *
 * // Polls the rates every minute until the program is interrupted.
 * export const keepRatesFresh = Effect.scoped(
 *   Effect.andThen(Query.mount(rates), Effect.never),
 * );
 * ```
 *
 * @see {@link results} to read each new result as well
 *
 * @since 0.1.1
 */
export const mount = <A, E>(
	query: Query<A, E>,
): Effect.Effect<void, never, QueryClient.QueryClient | Scope.Scope> =>
	QueryClient.QueryClient.use(({ registry }) => watch.mount(registry, query));

/**
 * A query's result, then each change to it, as a component reading it
 * with `useQuery` sees them: `Initial` before its first fetch and after
 * {@link reset} or {@link clear}, then a success or a failure, with
 * `waiting` set while a fetch is in progress. While the stream runs, the
 * query is in use, as with {@link mount}.
 *
 * A failure doesn't end the stream: the query retries and refetches as
 * its options say, and the stream shows each result. Filter with
 * `AsyncResult.isSuccess` to read values only. A query's `placeholder`
 * shows as a success that's `waiting`, as it does in `useQuery`, so a
 * reader that wants fetched values only also skips waiting results. The
 * stream ends when the client is disposed, or at once on a disposed
 * client; otherwise, it runs until it's interrupted, such as by
 * `Stream.take`. Every result is buffered until it's read, with no limit,
 * so a slow reader still sees each one; to keep only the latest, use
 * `Stream.buffer` with `strategy: "sliding"`.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as AsyncResult from "effect/reactivity/AsyncResult";
 * import * as Stream from "effect/Stream";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * declare const ticks: Stream.Stream<number>;
 *
 * const price = Query.stream({ key: ["price"], run: ticks });
 *
 * // Logs each price as it arrives.
 * export const logPrices = Query.results(price).pipe(
 *   Stream.filter(AsyncResult.isSuccess),
 *   Stream.runForEach((result) => Effect.log(result.value)),
 * );
 * ```
 *
 * @since 0.1.1
 */
export const results = <A, E>(
	query: Query<A, E>,
): Stream.Stream<
	AsyncResult.AsyncResult<A, E>,
	never,
	QueryClient.QueryClient
> =>
	Stream.unwrap(
		QueryClient.QueryClient.useSync(({ registry }) =>
			watch.results(registry, query),
		),
	);

/**
 * Writes a query's value. It's shown until a fetch settles after the write,
 * including while that fetch is in progress; if the fetch fails, it stays as
 * the query's last value. A query that isn't cached yet is cached with the
 * value, without fetching. The value counts as fresh data: a query
 * invalidated while nothing used it isn't refetched for it until it's older
 * than `staleTime`. The client's `queries` hooks don't run for it. Made in
 * a mutation's `optimistic`, the write is undone if the run fails.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * interface Todo {
 *   readonly id: number;
 *   readonly title: string;
 * }
 *
 * const todo = Query.family({
 *   key: ["todos", "detail"],
 *   run: (id: number): Effect.Effect<Todo> => Effect.succeed({ id, title: "" }),
 * });
 *
 * export const onSaved = (saved: Todo) => Query.set(todo(saved.id), saved);
 * ```
 *
 * @see {@link update} to write a value computed from the current one
 *
 * @since 0.1.0
 */
export const set = <A, E>(
	query: Query<A, E>,
	value: A,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	optimistic.write((registry) => cache.setValue(registry, query, value));

/**
 * Writes a value computed from a query's cached one, as {@link set} does,
 * and is undone the same way in a mutation's `optimistic`. Does nothing if
 * the query has no value.
 *
 * Given a {@link Family}, it writes every cached member, as
 * TanStack's `setQueriesData` does: `f` gets each member's value and its
 * argument. Members are the family's own queries, not every query under
 * its key, and only those with a value are written: none is created. In a
 * mutation's `optimistic`, a failed run puts each member back.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * interface Todo {
 *   readonly id: number;
 *   readonly done: boolean;
 * }
 *
 * const todos = Query.family({
 *   key: ["todos", "list"],
 *   run: (params: { readonly limit: number }): Effect.Effect<ReadonlyArray<Todo>> =>
 *     Effect.succeed([]),
 * });
 *
 * // Every cached list shows the todo as done.
 * export const markDone = (id: number) =>
 *   Query.update(todos, (list) =>
 *     list.map((todo) => (todo.id === id ? { ...todo, done: true } : todo)),
 *   );
 * ```
 *
 * @since 0.1.0
 */
export const update: {
	<A, E>(
		query: Query<A, E>,
		f: (value: A) => A,
	): Effect.Effect<void, never, QueryClient.QueryClient>;
	<Args, A, E>(
		family: Family<Args, A, E>,
		f: (value: A, args: Args) => A,
	): Effect.Effect<void, never, QueryClient.QueryClient>;
} = <Args, A, E>(
	target: Query<A, E> | Family<Args, A, E>,
	f: (value: A, args: Args) => A,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	optimistic.write((registry) =>
		internal.isQuery(target)
			? cache.updateValue(registry, target as Query<A, E>, (value) =>
					f(value, undefined as Args),
				)
			: cache.updateMembers(registry, target, f),
	);

/**
 * Marks the matching queries stale. Those in use (as {@link refetch}
 * defines it) refetch at once; the others refetch the next time they're
 * used. Completes without waiting for the refetches.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * declare const saveTodo: Effect.Effect<void>;
 *
 * // After saving, every query under "todos" is out of date.
 * export const save = Effect.andThen(saveTodo, Query.invalidate(["todos"]));
 * ```
 *
 * @see {@link refetch} to wait for the refetch
 * @see {@link reset} to drop the values too
 *
 * @since 0.1.0
 */
export const invalidate = (
	target: Target,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	QueryClient.QueryClient.useSync(({ registry }) =>
		targets.invalidate(registry, target),
	);

/**
 * Refetches the matching queries that are in use, and completes when they
 * have all settled. Their failures don't fail it: each query shows its own.
 *
 * A query is in use while something subscribes to it, or to an atom or
 * query that depends on it: a mounted component, say, or a mounted query
 * that reads it through {@link RunContext.result}. A dependent that is only
 * cached doesn't count.
 *
 * @example
 * ```ts
 * import { Query } from "@monarcode/effetch-query";
 *
 * // Pull to refresh: the spinner stops when this completes.
 * export const onRefresh = Query.refetch(["todos", "list"]);
 * ```
 *
 * @see {@link invalidate} to refetch without waiting, including queries not
 * in use
 *
 * @since 0.1.0
 */
export const refetch = (
	target: Target,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	QueryClient.QueryClient.use(({ registry }) =>
		targets.refetch(registry, target),
	);

/**
 * Puts the matching queries back to `Initial`, dropping their values and
 * any written with {@link set}. Those in use (as {@link refetch} defines it)
 * fetch again at once, and a fetch in progress is replaced; the others
 * fetch the next time they're used. Completes without waiting for the
 * fetches.
 *
 * @example
 * ```ts
 * import { Query } from "@monarcode/effetch-query";
 *
 * // After switching workspace, the projects list starts again.
 * export const onSwitchWorkspace = Query.reset(["projects"]);
 * ```
 *
 * @see {@link invalidate} to refetch and keep showing the values meanwhile
 * @see {@link clear} to drop the values without fetching, such as on
 * signing out
 *
 * @since 0.1.0
 */
export const reset = (
	target: Target,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	QueryClient.QueryClient.useSync(({ registry }) =>
		targets.reset(registry, target),
	);

/**
 * Drops the matching queries' values, and those written with {@link set},
 * without fetching: TanStack's `removeQueries` and `queryClient.clear()`.
 * Use it when the values must go and refetching would fail, such as on
 * signing out.
 *
 * - A query in use shows `Initial`, not waiting, and a fetch in progress is
 *   interrupted. It stays empty through focus, reconnect, `refetchInterval`
 *   and `Reactivity` keys, until something asks for it: a component that
 *   starts using it, {@link fetch}, {@link invalidate} or {@link refetch}.
 * - A component already showing it keeps showing `Initial`; one using
 *   `useSuspenseQuery` shows its Suspense fallback.
 * - A query not in use fetches the next time it's used, as after
 *   {@link reset}. So does one no one has read since `QueryClient.hydrate`
 *   gave it the server's value.
 * - A query whose `run` reads a cleared one through `ctx.result` is cleared
 *   too, since its value came from it. When it's asked for again, it asks
 *   for what it reads.
 * - A {@link fetch} waiting on it is interrupted, and a {@link refetch}
 *   waiting on it completes: neither starts a fetch.
 * - A mutation's optimistic write made before it isn't rolled back over it:
 *   the cleared values don't come back. One made after it is rolled back
 *   to the cleared state.
 * - With `keepPrevious`, a component doesn't show a cleared value as its
 *   previous one.
 *
 * A component reading a derived atom through `useAtomValue` doesn't ask
 * for the query, so it stays empty until something else does.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Query } from "@monarcode/effetch-query";
 *
 * declare const endSession: Effect.Effect<void>;
 *
 * // Nothing of the account shows, and nothing refetches without a session.
 * export const signOut = Effect.andThen(endSession, Query.clear([]));
 * ```
 *
 * @see {@link reset} to drop the values and fetch again at once
 *
 * @since 0.1.0
 */
export const clear = (
	target: Target,
): Effect.Effect<void, never, QueryClient.QueryClient> =>
	QueryClient.QueryClient.useSync(({ registry }) =>
		targets.clear(registry, target),
	);

/**
 * Combines targets into one {@link Group}, for acting on unrelated queries
 * together: pass it wherever a {@link Target} goes, to {@link refetch},
 * {@link invalidate}, {@link reset}, {@link clear}, a mutation's
 * `invalidates` or `useRefetch`. It matches every query one of its targets matches, and
 * each only once, so a family and one of its own queries in a group refetch
 * that query once. Groups given to it are flattened.
 *
 * Writes don't take a group, since a value can't fit queries of different
 * types: {@link set} and {@link update} take one query or family.
 *
 * Pass the targets as separate arguments, not an array: `[wallet,
 * transactions]` is a {@link Key}, which would match nothing, so
 * {@link GroupTargets} makes it a type error.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 *
 * import { Mutation, Query } from "@monarcode/effetch-query";
 * import { useRefetch } from "@monarcode/effetch-query/react";
 *
 * const wallet = Query.make({ key: ["wallet"], run: Effect.succeed(100) });
 * const transactions = Query.family({
 *   key: ["transactions"],
 *   run: (page: number) => Effect.succeed([`Page ${page}`]),
 * });
 *
 * // What the home screen shows, from two features.
 * export const home = Query.group(wallet, transactions);
 *
 * // Pull to refresh: the spinner stops once all of them have settled.
 * export const useHomeRefresh = () => {
 *   const { refetch, isRefetching } = useRefetch(home);
 *   return { refreshing: isRefetching, onRefresh: refetch };
 * };
 *
 * // A transfer changes everything the home screen shows.
 * export const transfer = Mutation.make({
 *   run: (amount: number) => Effect.succeed(amount),
 *   invalidates: [home],
 * });
 * ```
 *
 * @since 0.1.0
 */
export const group = <const Targets extends ReadonlyArray<Target>>(
	...targets: Targets & GroupTargets<Targets>
): Group => makeGroup(targets);
