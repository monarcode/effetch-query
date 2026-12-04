import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Stream from "effect/Stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Query, QueryClient } from "../src/index.js";
import {
	dispose,
	disposeClients,
	gate,
	makeClient,
	show,
	tracked,
	useFakeTimers,
} from "./helpers.js";

class Boom extends Data.TaggedError("Boom")<{ readonly message: string }> {}

afterEach(disposeClients);

/** Runs `effect` with `client` as its service, even once it's disposed. */
const withClient = <A, E>(
	client: QueryClient.QueryClient,
	effect: Effect.Effect<A, E, QueryClient.QueryClient>,
) =>
	Effect.runPromise(
		Effect.provideService(effect, QueryClient.QueryClient, client),
	);

describe("Query.mount", () => {
	it("fetches the query, and keeps it in use until the scope closes", async () => {
		const client = await makeClient();
		const { fetches, query } = tracked(["mount", "in use"], (n) =>
			Effect.succeed(n),
		);

		await client.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					yield* Query.mount(query);
					yield* Effect.promise(() =>
						vi.waitFor(() => expect(fetches.count).toBe(1)),
					);
					// In use, so `refetch` refetches it.
					yield* Query.refetch(["mount", "in use"]);
					expect(fetches.count).toBe(2);
				}),
			),
		);
		await client.runPromise(Query.refetch(["mount", "in use"]));

		expect(fetches.count).toBe(2);
		expect(await client.runPromise(Query.get(query))).toMatchObject({
			value: 2,
		});
	});

	it("refetches a stale cached query, as a mounting component does", async () => {
		const client = await makeClient();
		const { fetches, query } = tracked(["mount", "stale"], (n) =>
			Effect.succeed(n),
		);
		await client.runPromise(Query.fetch(query));

		await client.runPromise(
			Effect.scoped(
				Effect.andThen(
					Query.mount(query),
					Effect.promise(() =>
						vi.waitFor(() => expect(fetches.count).toBe(2)),
					),
				),
			),
		);

		expect(fetches.count).toBe(2);
	});

	it("polls on refetchInterval while mounted", async () => {
		useFakeTimers();
		const client = await makeClient();
		const { fetches, query } = tracked(
			["mount", "poll"],
			(n) => Effect.succeed(n),
			{ refetchInterval: "1 second", staleTime: "1 hour" },
		);
		const done = gate();
		const running = client.runPromise(
			Effect.scoped(Effect.andThen(Query.mount(query), done.wait)),
		);

		await vi.advanceTimersByTimeAsync(3_000);
		const polled = fetches.count;
		done.open();
		await running;
		await vi.advanceTimersByTimeAsync(3_000);

		expect(polled).toBe(4);
		expect(fetches.count).toBe(4);
	});

	it("does nothing on a disposed client", async () => {
		const client = await makeClient();
		const { fetches, query } = tracked(["mount", "disposed"], (n) =>
			Effect.succeed(n),
		);
		await dispose(client);

		await withClient(client, Effect.scoped(Query.mount(query)));

		expect(fetches.count).toBe(0);
	});
});

describe("Query.results", () => {
	it("shows the result, then each change", async () => {
		const client = await makeClient();
		const fetched = gate();
		const query = Query.make({
			key: ["results", "each"],
			run: Effect.as(fetched.wait, 1),
		});

		const seen = client.runPromise(
			Query.results(query).pipe(
				Stream.map(show),
				Stream.take(3),
				Stream.runCollect,
			),
		);
		await vi.waitFor(() =>
			expect(client.registry.get(query).waiting).toBe(true),
		);
		fetched.open();
		await vi.waitFor(async () =>
			expect(await client.runPromise(Query.get(query))).toMatchObject({
				value: 1,
			}),
		);
		await client.runPromise(Query.set(query, 2));

		expect(await seen).toEqual([
			"Initial(waiting)",
			"Success 1",
			"Success 2",
		]);
	});

	it("keeps going after a failure, and shows the retry's result", async () => {
		const client = await makeClient();
		const { query } = tracked(["results", "failure"], (n) =>
			n === 1
				? Effect.fail(new Boom({ message: "first" }))
				: Effect.succeed(n),
		);

		const results = await client.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					const seen: Array<AsyncResult.AsyncResult<number, Boom>> = [];
					yield* Effect.forkScoped(
						Stream.runForEach(Query.results(query), (result) =>
							Effect.sync(() => seen.push(result)),
						),
					);
					yield* Effect.promise(() =>
						vi.waitFor(() =>
							expect(seen.some(AsyncResult.isFailure)).toBe(true),
						),
					);
					yield* Query.refetch(["results", "failure"]);
					yield* Effect.promise(() =>
						vi.waitFor(() =>
							expect(seen.some(AsyncResult.isSuccess)).toBe(true),
						),
					);
					return seen;
				}),
			),
		);

		expect(results.filter((result) => !result.waiting).map(show)).toEqual([
			"Failure",
			"Success 2",
		]);
	});

	it("keeps the query in use while it runs", async () => {
		const client = await makeClient();
		const { fetches, query } = tracked(["results", "in use"], (n) =>
			Effect.succeed(n),
		);

		const values = await client.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					const seen: Array<number> = [];
					yield* Effect.forkScoped(
						Query.results(query).pipe(
							Stream.filter(AsyncResult.isSuccess),
							Stream.runForEach((result) =>
								Effect.sync(() => seen.push(result.value)),
							),
						),
					);
					yield* Effect.promise(() =>
						vi.waitFor(() => expect(seen).toEqual([1])),
					);
					// In use while the stream runs, so `refetch` refetches it.
					yield* Query.refetch(["results", "in use"]);
					yield* Effect.promise(() =>
						vi.waitFor(() => expect(seen).toEqual([1, 2])),
					);
					return seen;
				}),
			),
		);
		// Interrupted with its scope, it's no longer in use.
		await client.runPromise(Query.refetch(["results", "in use"]));

		expect(values).toEqual([1, 2]);
		expect(fetches.count).toBe(2);
	});

	it("ends when the client is disposed", async () => {
		const client = await makeClient();
		const { query } = tracked(["results", "dispose"], (n) =>
			Effect.succeed(n),
		);
		const seen = withClient(
			client,
			Stream.runCollect(Stream.map(Query.results(query), show)),
		);
		await vi.waitFor(async () =>
			expect(await client.runPromise(Query.get(query))).toMatchObject({
				value: 1,
			}),
		);

		await dispose(client);

		expect((await seen).at(-1)).toBe("Success 1");
	});

	it("ends at once on a disposed client", async () => {
		const client = await makeClient();
		const { fetches, query } = tracked(["results", "disposed"], (n) =>
			Effect.succeed(n),
		);
		await dispose(client);

		expect(
			await withClient(client, Stream.runCollect(Query.results(query))),
		).toEqual([]);
		expect(fetches.count).toBe(0);
	});
});
