import {
  computed,
  effectScope,
  hasInjectionContext,
  inject,
  reactive,
  type App,
  type EffectScope,
  type InjectionKey
} from "vue";

export interface StoreRegistry {
  readonly stores: Map<string, object>;
  readonly scope: EffectScope;
  install(app: App): void;
  dispose(): void;
}

export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

type ResolvedGetters<G> = {
  readonly [K in keyof G]: G[K] extends (...args: never[]) => infer R ? R : never;
};

export interface StoreBase<Id extends string, S extends object> {
  readonly $id: Id;
  $patch(partialState: DeepPartial<S>): void;
  $patch(mutator: (state: S) => void): void;
  $reset(): void;
}

export type ReactiveStore<
  Id extends string,
  S extends object,
  G extends Record<string, (state: S) => unknown>,
  A
> = S & ResolvedGetters<G> & A & StoreBase<Id, S>;

type StoreGettersTree<S> = Record<string, (state: S) => unknown>;

export interface DefineReactiveStoreOptions<
  Id extends string,
  S extends object,
  G extends StoreGettersTree<S>,
  A
> {
  state: () => S;
  getters?: G &
    StoreGettersTree<NoInfer<S>> &
    ThisType<NoInfer<S> & ResolvedGetters<G> & StoreBase<Id, NoInfer<S>>>;
  actions?: A & ThisType<NoInfer<S> & ResolvedGetters<G> & A & StoreBase<Id, NoInfer<S>>>;
}

const STORE_REGISTRY_KEY: InjectionKey<StoreRegistry> = Symbol("jiangkong-store-registry");

let activeStoreRegistry: StoreRegistry | undefined;
let defaultGlobalRegistry: StoreRegistry | undefined;

export function createStoreRegistry(): StoreRegistry {
  const stores = new Map<string, object>();
  const scope = effectScope(true);
  const registry: StoreRegistry = {
    stores,
    scope,
    install(app: App) {
      setActiveStoreRegistry(registry);
      app.provide(STORE_REGISTRY_KEY, registry);
    },
    dispose() {
      scope.stop();
      stores.clear();
      if (activeStoreRegistry === registry) {
        activeStoreRegistry = undefined;
      }
    }
  };
  return registry;
}

export function setActiveStoreRegistry(
  registry: StoreRegistry | undefined
): StoreRegistry | undefined {
  activeStoreRegistry = registry;
  return registry;
}

export function getActiveStoreRegistry(): StoreRegistry | undefined {
  if (hasInjectionContext()) {
    const injected = inject(STORE_REGISTRY_KEY, undefined);
    if (injected) {
      return injected;
    }
  }
  return activeStoreRegistry;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function mergePatchObject(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  protectedKeys?: ReadonlySet<string>
): void {
  for (const key of Object.keys(patch)) {
    if (protectedKeys?.has(key)) {
      continue;
    }
    const patchValue = patch[key];
    const targetValue = target[key];
    if (isPlainObject(targetValue) && isPlainObject(patchValue)) {
      mergePatchObject(targetValue, patchValue);
    } else {
      target[key] = patchValue;
    }
  }
}

export function defineReactiveStore<
  Id extends string,
  S extends object,
  G extends Record<string, (state: S) => unknown> = Record<never, never>,
  A = Record<never, never>
>(
  id: Id,
  options: DefineReactiveStoreOptions<Id, S, G, A>
): (registry?: StoreRegistry) => ReactiveStore<Id, S, G, A> {
  return function useStore(explicitRegistry?: StoreRegistry): ReactiveStore<Id, S, G, A> {
    const registry =
      explicitRegistry ??
      getActiveStoreRegistry() ??
      (defaultGlobalRegistry ??= createStoreRegistry());

    const existing = registry.stores.get(id);
    if (existing) {
      return existing as ReactiveStore<Id, S, G, A>;
    }

    const getters = (options.getters ?? {}) as Record<string, (state: S) => unknown>;
    const actions = (options.actions ?? {}) as Record<string, (...args: unknown[]) => unknown>;
    const protectedKeys = new Set<string>([
      "$id",
      "$patch",
      "$reset",
      ...Object.keys(getters),
      ...Object.keys(actions)
    ]);

    const rawStore: Record<string, unknown> = {
      $id: id,
      ...(options.state() as Record<string, unknown>)
    };
    const store = reactive(rawStore) as ReactiveStore<Id, S, G, A>;

    registry.scope.run(() => {
      for (const [key, getter] of Object.entries(getters)) {
        rawStore[key] = computed(() => getter.call(store, store));
      }
    });

    for (const [key, action] of Object.entries(actions)) {
      rawStore[key] = function (...args: unknown[]) {
        return action.apply(store, args);
      };
    }

    rawStore.$patch = function (partialOrMutator: DeepPartial<S> | ((state: S) => void)) {
      if (typeof partialOrMutator === "function") {
        (partialOrMutator as (state: S) => void)(store);
      } else if (partialOrMutator && typeof partialOrMutator === "object") {
        mergePatchObject(
          store as unknown as Record<string, unknown>,
          partialOrMutator as Record<string, unknown>,
          protectedKeys
        );
      }
    };

    rawStore.$reset = function () {
      const freshState = options.state() as Record<string, unknown>;
      for (const key of Object.keys(freshState)) {
        (store as unknown as Record<string, unknown>)[key] = freshState[key];
      }
    };

    registry.stores.set(id, store);
    return store;
  };
}
