// spitroast 1.4.4 (https://github.com/Cynosphere/spitroast), CC0-1.0, see LICENSE. The same patcher, with the code that
// runs on every call of a patched function made cheaper: the original built an array and a chain of closures for the
// instead patches and two Map iterators on each call, also with no instead patch at all. Discord calls some patched
// functions (getUser, the message rows) thousands of times while a chat scrolls.

// we use this array multiple times
export const patchTypes = ["a", "b", "i"];
export const patchedObjects = new Map();

// The hooks of each type as arrays, made again when one is added or removed rather than on every call
function relist(patch) {
    patch.A = [...patch.a.values()];
    patch.B = [...patch.b.values()];
    patch.I = [...patch.i.values()];
}

// calls relevant patches and returns the final result
function hook(funcName, funcParent, funcArgs, ctxt, isConstruct) {
    const patch = patchedObjects.get(funcParent)?.[funcName];
    // This is in the event that this function is being called after all patches are removed.
    if (!patch)
        return isConstruct
            ? Reflect.construct(funcParent[funcName], funcArgs, ctxt)
            : funcParent[funcName].apply(ctxt, funcArgs);

    // Before patches
    const before = patch.B;
    for (let n = 0; n < before.length; n++) {
        const maybefuncArgs = before[n].call(ctxt, funcArgs);
        if (Array.isArray(maybefuncArgs)) funcArgs = maybefuncArgs;
    }

    // Instead patches, the last added outermost, around the original function
    const instead = patch.I;
    let workingRetVal;
    if (instead.length === 0) {
        workingRetVal = isConstruct ? Reflect.construct(patch.o, funcArgs, ctxt) : patch.o.apply(ctxt, funcArgs);
    } else {
        let call = (...args) => isConstruct ? Reflect.construct(patch.o, args, ctxt) : patch.o.apply(ctxt, args);
        for (let n = 0; n < instead.length; n++) {
            const current = instead[n], prev = call;
            call = (...args) => current.call(ctxt, args, prev);
        }
        workingRetVal = call(...funcArgs);
    }

    // After patches
    const after = patch.A;
    for (let n = 0; n < after.length; n++) workingRetVal = after[n].call(ctxt, funcArgs, workingRetVal) ?? workingRetVal;

    return workingRetVal;
}

export function unpatch(funcParent, funcName, hookId, type) {
    const patchedObject = patchedObjects.get(funcParent);
    const patch = patchedObject?.[funcName];
    if (!patch?.[type].has(hookId)) return false;
    patch[type].delete(hookId);
    relist(patch);
    // If there are no more hooks for every type, remove the patch
    if (patchTypes.every(t => patch[t].size === 0)) {
        const success = Reflect.defineProperty(funcParent, funcName, {
            value: patch.o,
            writable: true,
            configurable: true,
        });
        if (!success) funcParent[funcName] = patch.o;
        delete patchedObject[funcName];
    }
    if (Object.keys(patchedObject).length == 0) patchedObjects.delete(funcParent);
    return true;
}

export function unpatchAll() {
    for (const [parentObject, patchedObject] of patchedObjects.entries())
        for (const funcName in patchedObject)
            for (const hookType of patchTypes)
                for (const hookId of patchedObject[funcName]?.[hookType].keys() ?? [])
                    unpatch(parentObject, funcName, hookId, hookType);
}

// creates a hook if needed, else just adds one to the patches array
const getPatchFunc = patchType => (funcName, funcParent, callback, oneTime = false) => {
    if (typeof funcParent[funcName] !== "function")
        throw new Error(`${funcName} is not a function in ${funcParent.constructor.name}`);
    if (!patchedObjects.has(funcParent)) patchedObjects.set(funcParent, Object.create(null));
    const parentInjections = patchedObjects.get(funcParent);
    if (!parentInjections[funcName]) {
        const origFunc = funcParent[funcName];
        parentInjections[funcName] = {
            o: origFunc,
            b: new Map(),
            i: new Map(),
            a: new Map(),
            A: [],
            B: [],
            I: [],
        };
        const runHook = (ctxt, args, construct) => {
            const ret = hook(funcName, funcParent, args, ctxt, construct);
            if (oneTime) unpatchThisPatch();
            return ret;
        };
        const replaceProxy = new Proxy(origFunc, {
            apply: (_, ctxt, args) => runHook(ctxt, args, false),
            construct: (_, args) => runHook(origFunc, args, true),
            get: (target, prop, receiver) => prop == "toString"
                ? origFunc.toString.bind(origFunc)
                : Reflect.get(target, prop, receiver),
        });
        // this works around breaking some async find implementation which listens for assigns via proxy
        const success = Reflect.defineProperty(funcParent, funcName, {
            value: replaceProxy,
            configurable: true,
            writable: true,
        });
        if (!success) funcParent[funcName] = replaceProxy;
    }
    const hookId = Symbol();
    const unpatchThisPatch = () => unpatch(funcParent, funcName, hookId, patchType);
    const patch = parentInjections[funcName];
    patch[patchType].set(hookId, callback);
    relist(patch);
    return unpatchThisPatch;
};

export const before = getPatchFunc("b");
export const instead = getPatchFunc("i");
export const after = getPatchFunc("a");
