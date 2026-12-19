import { findByProps } from "@metro";

type Callback = (Component: any, ret: JSX.Element) => JSX.Element | void;
const callbacks = new Map<string, Callback[]>();

export function onJsxCreate(Component: string, callback: Callback) {
    if (!callbacks.has(Component)) callbacks.set(Component, []);
    callbacks.get(Component)!.push(callback);
}

export function deleteJsxCreate(Component: string, callback: Callback) {
    if (!callbacks.has(Component)) return;
    const cbs = callbacks.get(Component)!;
    cbs.splice(cbs.indexOf(callback), 1);
    if (cbs.length === 0) callbacks.delete(Component);
}

type PropsHook = (props: any) => any;
const propsHooks = new Map<string, PropsHook>();

/**
 * Changes the props of every element of the component with this name, as it's created. For a component that can't be
 * found to patch it directly; one hook per name.
 */
export function onJsxProps(Component: string, hook: PropsHook) {
    propsHooks.set(Component, hook);
    return () => {
        if (propsHooks.get(Component) === hook) propsHooks.delete(Component);
    };
}

const wrapped = Symbol.for("moggcord.jsx.wrapped");

/**
 * Wraps one of the JSX runtime's functions. Every element the app creates goes through it, thousands a frame while a
 * list scrolls, so this is a plain function rather than a patch: a patch went through a Proxy and made several arrays
 * and closures for each element, which was enough to make scrolling stutter.
 */
function wrap(original: Function) {
    const jsx = function (this: any, type: any, props: any, key: any) {
        if (propsHooks.size && type) {
            const hook = propsHooks.get(typeof type === "function" ? type.name : type.type?.name);
            if (hook) {
                props = hook(props);
                if (arguments.length > 3) {
                    const args = Array.prototype.slice.call(arguments);
                    args[1] = props;
                    return finish(original.apply(this, args), type);
                }
            }
        }
        return finish(arguments.length > 3 ? original.apply(this, arguments) : original.call(this, type, props, key), type);
    };
    (jsx as any)[wrapped] = original;
    return jsx;
}

function finish(ret: any, type: any) {
    // Band-aid fix for iOS invalid element type crashes
    if (ret && typeof ret.type === "undefined") {
        ret.type = "RCTView";
        return ret;
    }

    if (callbacks.size && typeof type === "function") {
        const cbs = callbacks.get(type.name);
        if (cbs) {
            let result = ret;
            for (const cb of cbs) {
                const changed = cb(type, result);
                if (changed !== undefined) result = changed;
            }
            return result;
        }
    }
    return ret;
}

/**
 * @internal
 */
export function patchJsx() {
    const runtime = findByProps("jsx", "jsxs");
    if (!runtime) throw new Error("React's JSX runtime wasn't found");
    const restore: Array<() => void> = [];

    for (const name of ["jsx", "jsxs"]) {
        const original = runtime[name];
        if (typeof original !== "function" || original[wrapped]) continue;
        const replacement = wrap(original);
        if (!Reflect.defineProperty(runtime, name, { value: replacement, configurable: true, writable: true })) runtime[name] = replacement;
        restore.push(() => {
            // Something patched it again since and would be undone too
            if (runtime[name] !== replacement) return;
            if (!Reflect.defineProperty(runtime, name, { value: original, configurable: true, writable: true })) runtime[name] = original;
        });
    }

    return () => restore.forEach(r => r());
}
