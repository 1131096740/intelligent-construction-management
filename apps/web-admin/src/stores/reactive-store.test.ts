import { computed, createRenderer, defineComponent, h, nextTick, ref, watch } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStoreRegistry,
  defineReactiveStore,
  getActiveStoreRegistry,
  setActiveStoreRegistry
} from "./reactive-store";

interface StubNode {
  text: string;
  children: StubNode[];
  parent: StubNode | null;
}

function createTextRenderer() {
  const detach = (node: StubNode) => {
    if (!node.parent) return;
    const idx = node.parent.children.indexOf(node);
    if (idx >= 0) node.parent.children.splice(idx, 1);
    node.parent = null;
  };
  return createRenderer<StubNode, StubNode>({
    patchProp() {},
    insert(child, parent) {
      detach(child);
      child.parent = parent;
      parent.children.push(child);
    },
    remove: detach,
    createElement: () => ({ text: "", children: [], parent: null }),
    createText: (text) => ({ text, children: [], parent: null }),
    createComment: () => ({ text: "", children: [], parent: null }),
    setText(node, text) {
      node.text = text;
    },
    setElementText(node, text) {
      node.children = [];
      node.text = text;
    },
    parentNode: (node) => node.parent,
    nextSibling: () => null
  });
}

function collectText(node: StubNode): string {
  return `${node.text}${node.children.map(collectText).join("")}`;
}

describe("reactive-store", () => {
  afterEach(() => {
    setActiveStoreRegistry(undefined);
  });

  it("isolates store instances and WeakMap identities across registries", () => {
    const metadataByStore = new WeakMap<object, string>();
    const useCounterStore = defineReactiveStore("counter-isolation", {
      state: () => ({
        count: 0,
        label: "init"
      }),
      getters: {
        doubled: (state) => state.count * 2
      },
      actions: {
        tag(value: string) {
          metadataByStore.set(this, value);
          return this;
        },
        readTag() {
          return metadataByStore.get(this) ?? null;
        },
        increment(step = 1) {
          this.count += step;
        }
      }
    });

    const regA = createStoreRegistry();
    const regB = createStoreRegistry();

    setActiveStoreRegistry(regA);
    const storeA = useCounterStore();
    expect(storeA.tag("tab-A")).toBe(storeA);
    storeA.increment(3);

    setActiveStoreRegistry(regB);
    const storeB = useCounterStore();
    expect(storeB).not.toBe(storeA);
    expect(storeB.count).toBe(0);
    expect(storeB.readTag()).toBeNull();
    expect(storeB.tag("tab-B")).toBe(storeB);

    // WeakMap lookups inside actions match the exact store proxy returned to callers
    expect(metadataByStore.get(storeA)).toBe("tab-A");
    expect(metadataByStore.get(storeB)).toBe("tab-B");
    expect(storeA.readTag()).toBe("tab-A");
    expect(storeB.readTag()).toBe("tab-B");
    expect(storeA.doubled).toBe(6);
    expect(storeB.doubled).toBe(0);
  });

  it("keeps getters reactive in computed(), watch(), and Vue render trees", async () => {
    const reg = createStoreRegistry();
    setActiveStoreRegistry(reg);

    const useSessionStore = defineReactiveStore("session-reactivity", {
      state: () => ({
        token: null as string | null,
        user: null as { id: string; name: string } | null
      }),
      getters: {
        isAuthenticated: (state) => Boolean(state.token && state.user)
      },
      actions: {
        signIn(token: string, name: string) {
          this.token = token;
          this.user = { id: "u1", name };
        },
        signOut() {
          this.token = null;
          this.user = null;
        }
      }
    });

    const store = useSessionStore();
    const derived = computed(() => (store.isAuthenticated ? `hi:${store.user?.name}` : "anon"));
    const observed: boolean[] = [];
    const stopWatch = watch(
      () => store.isAuthenticated,
      (next) => observed.push(next)
    );

    const { createApp } = createTextRenderer();
    const root: StubNode = { text: "", children: [], parent: null };
    const Comp = defineComponent({
      setup() {
        const s = useSessionStore();
        return () => h("div", s.isAuthenticated ? `AUTH:${s.user?.name}` : "GUEST");
      }
    });
    const app = createApp(Comp);
    app.use(reg);
    app.mount(root);

    expect(derived.value).toBe("anon");
    expect(collectText(root)).toBe("GUEST");

    store.signIn("tok-1", "李工");
    await nextTick();
    expect(store.isAuthenticated).toBe(true);
    expect(derived.value).toBe("hi:李工");
    expect(collectText(root)).toBe("AUTH:李工");
    expect(observed).toEqual([true]);

    store.signOut();
    await nextTick();
    expect(store.isAuthenticated).toBe(false);
    expect(derived.value).toBe("anon");
    expect(collectText(root)).toBe("GUEST");
    expect(observed).toEqual([true, false]);

    stopWatch();
    app.unmount();
  });

  it("supports $patch (object deep merge & mutator fn), $reset(), destructured actions, and vi.spyOn", () => {
    setActiveStoreRegistry(createStoreRegistry());

    const useProfileStore = defineReactiveStore("profile-patch-reset", {
      state: () => ({
        accessToken: null as string | null,
        user: null as { id: string; name: string; roles: string[] } | null,
        locked: false
      }),
      getters: {
        hasToken: (state) => Boolean(state.accessToken)
      },
      actions: {
        helper() {
          this.locked = true;
        },
        triggerLock() {
          this.helper();
        }
      }
    });

    const store = useProfileStore();
    store.$patch({
      accessToken: "t1",
      user: { id: "u1", name: "甲", roles: ["employee"] }
    });
    expect(store.hasToken).toBe(true);
    expect(store.user).toEqual({ id: "u1", name: "甲", roles: ["employee"] });

    // Nested plain-object merge keeps untouched sibling fields while replacing arrays cleanly
    store.$patch({
      user: { name: "乙", roles: ["chairman"] }
    });
    expect(store.user).toEqual({ id: "u1", name: "乙", roles: ["chairman"] });

    // Function form $patch
    store.$patch((state) => {
      state.locked = true;
    });
    expect(store.locked).toBe(true);

    // $reset restores initial state without breaking getters
    store.$reset();
    expect(store.accessToken).toBeNull();
    expect(store.user).toBeNull();
    expect(store.locked).toBe(false);
    expect(store.hasToken).toBe(false);

    // Destructured action preserves store proxy `this`, and vi.spyOn intercepts internal `this.helper()`
    const helperSpy = vi.spyOn(store, "helper");
    const { triggerLock } = store;
    triggerLock();
    expect(helperSpy).toHaveBeenCalledTimes(1);
    expect(store.locked).toBe(true);
    helperSpy.mockRestore();
  });

  it("returns undefined from getActiveStoreRegistry when none is active and injects per-app registry via app.use()", () => {
    expect(getActiveStoreRegistry()).toBeUndefined();

    const useFlagStore = defineReactiveStore("app-flag", {
      state: () => ({ value: "default" })
    });

    const reg1 = createStoreRegistry();
    const reg2 = createStoreRegistry();
    useFlagStore(reg1).value = "app-1";
    useFlagStore(reg2).value = "app-2";

    const readFromApp = (reg: ReturnType<typeof createStoreRegistry>) => {
      const seen = ref("");
      const { createApp } = createTextRenderer();
      const root: StubNode = { text: "", children: [], parent: null };
      const app = createApp(
        defineComponent({
          setup() {
            seen.value = useFlagStore().value;
            return () => h("div", seen.value);
          }
        })
      );
      app.use(reg);
      app.mount(root);
      app.unmount();
      return seen.value;
    };

    expect(readFromApp(reg1)).toBe("app-1");
    expect(readFromApp(reg2)).toBe("app-2");

    reg2.dispose();
    expect(getActiveStoreRegistry()).toBeUndefined();
  });
});
