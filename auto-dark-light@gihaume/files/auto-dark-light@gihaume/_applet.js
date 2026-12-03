/*
mobx

The MIT License (MIT)

Copyright (c) 2015 Michel Weststrate

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
/*
suncalc

Copyright (c) 2026, Volodymyr Agafonkin
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are
permitted provided that the following conditions are met:

   1. Redistributions of source code must retain the above copyright notice, this list of
      conditions and the following disclaimer.

   2. Redistributions in binary form must reproduce the above copyright notice, this list
      of conditions and the following disclaimer in the documentation and/or other materials
      provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/

import GLib$1 from "gi://GLib";
import Gio$1 from "gi://Gio";

const niceErrors = {
    0: `Invalid value for configuration 'enforceActions', expected 'never', 'always' or 'observed'`,
    1(annotationType, key) {
        return `Cannot apply '${annotationType}' to '${key.toString()}': Field not found.`;
    },
    /*
  2(prop) {
      return `invalid decorator for '${prop.toString()}'`
  },
  3(prop) {
      return `Cannot decorate '${prop.toString()}': action can only be used on properties with a function value.`
  },
  4(prop) {
      return `Cannot decorate '${prop.toString()}': computed can only be used on getter properties.`
  },
  */
    5: "'keys()' can only be used on observable objects, arrays, sets and maps",
    6: "'values()' can only be used on observable objects, arrays, sets and maps",
    7: "'entries()' can only be used on observable objects, arrays and maps",
    8: "'set()' can only be used on observable objects, arrays and maps",
    9: "'remove()' can only be used on observable objects, arrays and maps",
    10: "'has()' can only be used on observable objects, arrays and maps",
    11: "'get()' can only be used on observable objects, arrays and maps",
    12: `Invalid annotation`,
    13: `Dynamic observable objects cannot be frozen. If you're passing observables to 3rd party component/function that calls Object.freeze, pass copy instead: toJS(observable)`,
    14: "Intercept handlers should return nothing or a change object",
    15: `Observable arrays cannot be frozen. If you're passing observables to 3rd party component/function that calls Object.freeze, pass copy instead: toJS(observable)`,
    16: `Modification exception: the internal structure of an observable array was changed.`,
    19(other) {
        return (
            "Cannot initialize from classes that inherit from Map: "
            + other.constructor.name
        );
    },
    20(other) {
        return "Cannot initialize map from " + other;
    },
    21(dataStructure) {
        return `Cannot convert to map from '${dataStructure}'`;
    },
    23: "It is not possible to get index atoms from arrays",
    24(thing) {
        return "Cannot obtain administration from " + thing;
    },
    25(property, name) {
        return `the entry '${property}' does not exist in the observable map '${name}'`;
    },
    26: "please specify a property",
    27(property, name) {
        return `no observable property '${property.toString()}' found on the observable object '${name}'`;
    },
    28(thing) {
        return "Cannot obtain atom from " + thing;
    },
    29: "Expecting some object",
    30: "invalid action stack. did you forget to finish an action?",
    31: "missing option for computed: get",
    32(name, derivation) {
        return `Cycle detected in computation ${name}: ${derivation}`;
    },
    33(name) {
        return `The setter of computed value '${name}' is trying to update itself. Did you intend to update an _observable_ value, instead of the computed property?`;
    },
    34(name) {
        return `[ComputedValue '${name}'] It is not possible to assign a new value to a computed value.`;
    },
    35: "There are multiple, different versions of MobX active. Make sure MobX is loaded only once or use `configure({ isolateGlobalState: true })`",
    36: "isolateGlobalState should be called before MobX is running any reactions",
    37(method) {
        return `[mobx] \`observableArray.${method}()\` mutates the array in-place, which is not allowed inside a derivation. Use \`array.slice().${method}()\` instead`;
    },
    38: "'ownKeys()' can only be used on observable objects",
    39: "'defineProperty()' can only be used on observable objects",
    40(length) {
        return "Out of range: " + length;
    },
    41(other) {
        return "Cannot initialize set from " + other;
    },
    42(key) {
        return `Invalid index: '${key}'`;
    },
    43(annotationType, name, kind) {
        return (
            `Cannot apply '${annotationType}' to '${name}' (kind: ${kind}):`
            + `\n'${annotationType}' can only be used on properties with a function value.`
        );
    },
    44(annotationType) {
        return `'${annotationType}' can only be used with 'makeObservable'`;
    },
};
const errors = niceErrors;
function die(error, ...args) {
    {
        let e = typeof error === "string" ? error : errors[error];
        if (typeof e === "function") e = e.apply(null, args);
        throw new Error(`[MobX] ${e}`);
    }
}

// We shorten anything used > 5 times
const assign = Object.assign;
const getDescriptor = Object.getOwnPropertyDescriptor;
const defineProperty = Object.defineProperty;
const objectPrototype = Object.prototype;
const getPrototypeOf = Object.getPrototypeOf;
const arrayFrom = Array.from;
const isArray = Array.isArray;
const EMPTY_ARRAY = [];
Object.freeze(EMPTY_ARRAY);
const EMPTY_OBJECT = {};
Object.freeze(EMPTY_OBJECT);
const plainObjectString = /*#__PURE__*/ Object.toString();
function getNextId() {
    return ++globalState.mobxGuid;
}
/**
 * Makes sure that the provided function is invoked at most once.
 */
function once(func) {
    let invoked = false;
    return function () {
        if (invoked) {
            return;
        }
        invoked = true;
        return func.apply(this, arguments);
    };
}
const noop = () => {};
function isFunction(fn) {
    return typeof fn === "function";
}
function isStringish(value) {
    const t = typeof value;
    switch (t) {
        case "string":
        case "symbol":
        case "number":
            return true;
    }
    return false;
}
function isObject(value) {
    return value !== null && typeof value === "object";
}
function isPlainObject(value) {
    if (!isObject(value)) {
        return false;
    }
    const proto = getPrototypeOf(value);
    if (proto == null || proto === objectPrototype) {
        return true;
    }
    const protoConstructor = hasProp(proto, "constructor") && proto.constructor;
    return (
        typeof protoConstructor === "function"
        && protoConstructor.toString() === plainObjectString
    );
}
// https://stackoverflow.com/a/37865170
function isGenerator(obj) {
    const constructor = obj == null ? void 0 : obj.constructor;
    if (!constructor) {
        return false;
    }
    if (
        "GeneratorFunction" === constructor.name
        || "GeneratorFunction" === constructor.displayName
    ) {
        return true;
    }
    return false;
}
function addHiddenProp(object, propName, value) {
    defineProperty(object, propName, {
        enumerable: false,
        writable: true,
        configurable: true,
        value,
    });
}
function addHiddenFinalProp(object, propName, value) {
    defineProperty(object, propName, {
        enumerable: false,
        writable: false,
        configurable: true,
        value,
    });
}
function createInstanceofPredicate(name, theClass) {
    const propName = "isMobX" + name;
    theClass.prototype[propName] = true;
    return function (x) {
        return isObject(x) && x[propName] === true;
    };
}
/**
 * Yields true for both native and observable Map, even across different windows.
 */
function isES6Map(thing) {
    return (
        thing != null && objectPrototype.toString.call(thing) === "[object Map]"
    );
}
/**
 * Makes sure a Map is an instance of non-inherited native or observable Map.
 */
function isPlainES6Map(thing) {
    const mapProto = getPrototypeOf(thing);
    const objectProto = getPrototypeOf(mapProto);
    const nullProto = getPrototypeOf(objectProto);
    return nullProto === null;
}
/**
 * Yields true for both native and observable Set, even across different windows.
 */
function isES6Set(thing) {
    return (
        thing != null && objectPrototype.toString.call(thing) === "[object Set]"
    );
}
/**
 * Returns the following: own enumerable keys and symbols.
 */
function getPlainObjectKeys(object) {
    const keys = Object.keys(object);
    const symbols = Object.getOwnPropertySymbols(object);
    if (!symbols.length) {
        return keys;
    }
    return [
        ...keys,
        ...symbols.filter(s =>
            objectPrototype.propertyIsEnumerable.call(object, s),
        ),
    ];
}
// From Immer utils
// Returns all own keys, including non-enumerable and symbolic
const ownKeys = Reflect.ownKeys;
function stringifyKey(key) {
    if (typeof key === "string") {
        return key;
    }
    if (typeof key === "symbol") {
        return key.toString();
    }
    return new String(key).toString();
}
function toPrimitive(value) {
    return value === null
        ? null
        : typeof value === "object"
          ? "" + value
          : value;
}
function hasProp(target, prop) {
    return objectPrototype.hasOwnProperty.call(target, prop);
}
const getOwnPropertyDescriptors = Object.getOwnPropertyDescriptors;
function getFlag(flags, mask) {
    return !!(flags & mask);
}
function setFlag(flags, mask, newValue) {
    if (newValue) {
        flags |= mask;
    } else {
        flags &= ~mask;
    }
    return flags;
}

function assert20223DecoratorType(context, types) {
    if (!types.includes(context.kind)) {
        die(
            `The decorator applied to '${String(context.name)}' cannot be used on a ${context.kind} element`,
        );
    }
}
/**
 * The key under which the administration keeps a decorated member.
 * `context.name` of a private member is only its description, like "#value". A class and its
 * subclass can each declare a private member with that description, so every private member
 * gets a key of its own.
 */
function getDecoratedMemberKey(context) {
    return context.private ? Symbol(String(context.name)) : context.name;
}

const $mobx = /*#__PURE__*/ Symbol("mobx administration");
class Atom {
    /**
     * Create a new atom. For debugging purposes it is recommended to give it a name.
     * The onBecomeObserved and onBecomeUnobserved callbacks can be used for resource management.
     */
    constructor(name_ = "Atom@" + getNextId()) {
        this.name_ = void 0;
        this.flags_ = 0b000;
        // Allocated lazily on first observer to save memory.
        this.observers_ = null;
        this.lastAccessedBy_ = 0;
        this.lowestObserverState_ = -1; /* IDerivationState_.NOT_TRACKING_ */
        // onBecomeObservedListeners
        this.onBOL = void 0;
        // onBecomeUnobservedListeners
        this.onBUOL = void 0;
        this.name_ = name_;
    }
    // for effective unobserving. BaseAtom has true, for extra optimization, so its onBecomeUnobserved never gets called, because it's not needed
    get isBeingObserved() {
        return getFlag(this.flags_, 1 /* AtomFlags.isBeingObserved */);
    }
    set isBeingObserved(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            1 /* AtomFlags.isBeingObserved */,
            newValue,
        );
    }
    get isPendingUnobservation() {
        return getFlag(this.flags_, 2 /* AtomFlags.isPendingUnobservation */);
    }
    set isPendingUnobservation(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            2 /* AtomFlags.isPendingUnobservation */,
            newValue,
        );
    }
    get diffValue() {
        return getFlag(this.flags_, 4 /* AtomFlags.diffValue */) ? 1 : 0;
    }
    set diffValue(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            4 /* AtomFlags.diffValue */,
            newValue === 1 ? true : false,
        );
    }
    onBO() {
        if (this.onBOL) {
            this.onBOL.forEach(listener => listener());
        }
    }
    onBUO() {
        if (this.onBUOL) {
            this.onBUOL.forEach(listener => listener());
        }
    }
    /**
     * Invoke this method to notify mobx that your atom has been used somehow.
     * Returns true if there is currently a reactive context.
     */
    reportObserved() {
        return reportObserved(this);
    }
    /**
     * Invoke this method _after_ this method has changed to signal mobx that all its observers should invalidate.
     */
    reportChanged() {
        startBatch();
        propagateChanged(this);
        endBatch();
    }
    toString() {
        return this.name_;
    }
}
const isAtom = /*#__PURE__*/ createInstanceofPredicate("Atom", Atom);
function createAtom(
    name,
    onBecomeObservedHandler = noop,
    onBecomeUnobservedHandler = noop,
) {
    const atom = new Atom(name);
    // default `noop` listener will not initialize the hook Set
    if (onBecomeObservedHandler !== noop) {
        atom.onBOL = new Set([onBecomeObservedHandler]);
    }
    if (onBecomeUnobservedHandler !== noop) {
        atom.onBUOL = new Set([onBecomeUnobservedHandler]);
    }
    return atom;
}
function compareStructural(a, b) {
    return deepEqual(a, b);
}
const compareDefault = Object.is;

function deepEnhancer(v, _, name) {
    // primitives can never be made observable; skip the type checks below
    if (v === null || (typeof v !== "object" && typeof v !== "function")) {
        return v;
    }
    // it is an observable already, done
    if (isObservable(v)) {
        return v;
    }
    // something that can be converted and mutated?
    if (isArray(v)) {
        return observable.array(v, { name });
    }
    if (isPlainObject(v)) {
        return observable.object(v, undefined, { name });
    }
    if (isES6Map(v)) {
        return observable.map(v, { name });
    }
    if (isES6Set(v)) {
        return observable.set(v, { name });
    }
    if (typeof v === "function" && !isAction(v) && !isFlow(v)) {
        if (isGenerator(v)) {
            return flow(v);
        } else {
            return autoAction(name, v);
        }
    }
    return v;
}
function referenceEnhancer(newValue) {
    // never turn into an observable
    return newValue;
}
function refStructEnhancer(v, oldValue) {
    if (isObservable(v)) {
        die(`observableStruct should not be used with observable values`);
    }
    if (deepEqual(v, oldValue)) {
        return oldValue;
    }
    return v;
}

const OVERRIDE = "override";
function isOverride(annotation) {
    return annotation.annotationType_ === OVERRIDE;
}

function createActionAnnotation(name, options) {
    return {
        annotationType_: name,
        options_: options,
        make_: make_$5,
        extend_: extend_$4,
    };
}
function make_$5(adm, key, descriptor, source) {
    var _this$options_;
    // bound
    if ((_this$options_ = this.options_) != null && _this$options_.bound) {
        return this.extend_(adm, key, descriptor, false) === null
            ? 0 /* MakeResult.Cancel */
            : 1; /* MakeResult.Break */
    }
    // own
    if (source === adm.target_) {
        return this.extend_(adm, key, descriptor, false) === null
            ? 0 /* MakeResult.Cancel */
            : 2; /* MakeResult.Continue */
    }
    // prototype
    if (isAction(descriptor.value)) {
        // A prototype could have been annotated already by other constructor,
        // rest of the proto chain must be annotated already
        return 1; /* MakeResult.Break */
    }
    const actionDescriptor = createActionDescriptor(
        adm,
        this,
        key,
        descriptor,
        false,
    );
    defineProperty(source, key, actionDescriptor);
    return 2; /* MakeResult.Continue */
}
function extend_$4(adm, key, descriptor, proxyTrap) {
    const actionDescriptor = createActionDescriptor(adm, this, key, descriptor);
    return adm.defineProperty_(key, actionDescriptor, proxyTrap);
}
function decorateAction20223_(annotation, mthd, context) {
    {
        assert20223DecoratorType(context, ["method", "field"]);
    }
    const { kind, name, addInitializer } = context;
    const ann = annotation;
    const _createAction = m => {
        var _ann$options_$name,
            _ann$options_,
            _ann$options_$autoAct,
            _ann$options_2;
        return createAction(
            (_ann$options_$name =
                (_ann$options_ = ann.options_) == null
                    ? void 0
                    : _ann$options_.name) != null
                ? _ann$options_$name
                : name.toString(),
            m,
            (_ann$options_$autoAct =
                (_ann$options_2 = ann.options_) == null
                    ? void 0
                    : _ann$options_2.autoAction) != null
                ? _ann$options_$autoAct
                : false,
        );
    };
    if (kind == "field") {
        return function (initMthd) {
            var _ann$options_3;
            let mthd = initMthd;
            if (!isAction(mthd)) {
                mthd = _createAction(mthd);
            }
            if (
                (_ann$options_3 = ann.options_) != null
                && _ann$options_3.bound
            ) {
                mthd = mthd.bind(this);
                mthd.isMobxAction = true;
            }
            return mthd;
        };
    }
    if (kind == "method") {
        var _ann$options_4;
        if (!isAction(mthd)) {
            mthd = _createAction(mthd);
        }
        if ((_ann$options_4 = ann.options_) != null && _ann$options_4.bound) {
            addInitializer(function () {
                const self = this;
                const bound = self[name].bind(self);
                bound.isMobxAction = true;
                self[name] = bound;
            });
        }
        return mthd;
    }
    die(43, ann.annotationType_, String(name), kind);
}
function assertActionDescriptor(adm, { annotationType_ }, key, { value }) {
    if (!isFunction(value)) {
        die(
            `Cannot apply '${annotationType_}' to '${adm.name_}.${key.toString()}':`
                + `\n'${annotationType_}' can only be used on properties with a function value.`,
        );
    }
}
function createActionDescriptor(
    adm,
    annotation,
    key,
    descriptor,
    // provides ability to disable safeDescriptors for prototypes
    safeDescriptors = globalState.safeDescriptors,
) {
    var _annotation$options_,
        _annotation$options_$,
        _annotation$options_2,
        _annotation$options_$2,
        _annotation$options_3,
        _annotation$options_4,
        _adm$proxy_2;
    assertActionDescriptor(adm, annotation, key, descriptor);
    let { value } = descriptor;
    if (
        (_annotation$options_ = annotation.options_) != null
        && _annotation$options_.bound
    ) {
        var _adm$proxy_;
        value = value.bind(
            (_adm$proxy_ = adm.proxy_) != null ? _adm$proxy_ : adm.target_,
        );
    }
    return {
        value: createAction(
            (_annotation$options_$ =
                (_annotation$options_2 = annotation.options_) == null
                    ? void 0
                    : _annotation$options_2.name) != null
                ? _annotation$options_$
                : key.toString(),
            value,
            (_annotation$options_$2 =
                (_annotation$options_3 = annotation.options_) == null
                    ? void 0
                    : _annotation$options_3.autoAction) != null
                ? _annotation$options_$2
                : false,
            // https://github.com/mobxjs/mobx/discussions/3140
            (_annotation$options_4 = annotation.options_) != null
                && _annotation$options_4.bound
                ? (_adm$proxy_2 = adm.proxy_) != null
                    ? _adm$proxy_2
                    : adm.target_
                : undefined,
        ),
        // Non-configurable for classes
        // prevents accidental field redefinition in subclass
        configurable: safeDescriptors ? adm.isPlainObject_ : true,
        // https://github.com/mobxjs/mobx/pull/2641#issuecomment-737292058
        enumerable: false,
        // Non-obsevable, therefore non-writable
        // Also prevents rewriting in subclass constructor
        writable: safeDescriptors ? false : true,
    };
}

function createFlowAnnotation(name, options) {
    return {
        annotationType_: name,
        options_: options,
        make_: make_$4,
        extend_: extend_$3,
    };
}
function make_$4(adm, key, descriptor, source) {
    var _this$options_;
    // own
    if (source === adm.target_) {
        return this.extend_(adm, key, descriptor, false) === null
            ? 0 /* MakeResult.Cancel */
            : 2; /* MakeResult.Continue */
    }
    // prototype
    // bound - must annotate protos to support super.flow()
    if (
        (_this$options_ = this.options_) != null
        && _this$options_.bound
        && (!hasProp(adm.target_, key) || !isFlow(adm.target_[key]))
    ) {
        if (this.extend_(adm, key, descriptor, false) === null) {
            return 0; /* MakeResult.Cancel */
        }
    }
    if (isFlow(descriptor.value)) {
        // A prototype could have been annotated already by other constructor,
        // rest of the proto chain must be annotated already
        return 1; /* MakeResult.Break */
    }
    const flowDescriptor = createFlowDescriptor(
        adm,
        this,
        key,
        descriptor,
        false,
        false,
    );
    defineProperty(source, key, flowDescriptor);
    return 2; /* MakeResult.Continue */
}
function extend_$3(adm, key, descriptor, proxyTrap) {
    var _this$options_2;
    const flowDescriptor = createFlowDescriptor(
        adm,
        this,
        key,
        descriptor,
        (_this$options_2 = this.options_) == null
            ? void 0
            : _this$options_2.bound,
    );
    return adm.defineProperty_(key, flowDescriptor, proxyTrap);
}
function decorateFlow20223_(annotation, mthd, context) {
    var _annotation$options_;
    {
        assert20223DecoratorType(context, ["method"]);
    }
    const { name, addInitializer } = context;
    if (!isFlow(mthd)) {
        mthd = flow(mthd);
    }
    if (
        (_annotation$options_ = annotation.options_) != null
        && _annotation$options_.bound
    ) {
        addInitializer(function () {
            const self = this;
            const bound = self[name].bind(self);
            bound.isMobXFlow = true;
            self[name] = bound;
        });
    }
    return mthd;
}
function assertFlowDescriptor(adm, { annotationType_ }, key, { value }) {
    if (!isFunction(value)) {
        die(
            `Cannot apply '${annotationType_}' to '${adm.name_}.${key.toString()}':`
                + `\n'${annotationType_}' can only be used on properties with a generator function value.`,
        );
    }
}
function createFlowDescriptor(
    adm,
    annotation,
    key,
    descriptor,
    bound,
    // provides ability to disable safeDescriptors for prototypes
    safeDescriptors = globalState.safeDescriptors,
) {
    assertFlowDescriptor(adm, annotation, key, descriptor);
    let { value } = descriptor;
    // In case of flowBound, the descriptor can be from already annotated prototype
    if (!isFlow(value)) {
        value = flow(value);
    }
    if (bound) {
        var _adm$proxy_;
        // We do not keep original function around, so we bind the existing flow
        value = value.bind(
            (_adm$proxy_ = adm.proxy_) != null ? _adm$proxy_ : adm.target_,
        );
        // This is normally set by `flow`, but `bind` returns new function...
        value.isMobXFlow = true;
    }
    return {
        value,
        // Non-configurable for classes
        // prevents accidental field redefinition in subclass
        configurable: safeDescriptors ? adm.isPlainObject_ : true,
        // https://github.com/mobxjs/mobx/pull/2641#issuecomment-737292058
        enumerable: false,
        // Non-obsevable, therefore non-writable
        // Also prevents rewriting in subclass constructor
        writable: safeDescriptors ? false : true,
    };
}

function createComputedAnnotation(name, options) {
    return {
        annotationType_: name,
        options_: options,
        make_: make_$3,
        extend_: extend_$2,
    };
}
function make_$3(adm, key, descriptor) {
    return this.extend_(adm, key, descriptor, false) === null
        ? 0 /* MakeResult.Cancel */
        : 1; /* MakeResult.Break */
}
function extend_$2(adm, key, descriptor, proxyTrap) {
    assertComputedDescriptor(adm, this, key, descriptor);
    return adm.defineComputedProperty_(
        key,
        assign({}, this.options_, { get: descriptor.get, set: descriptor.set }),
        proxyTrap,
    );
}
function decorateComputed20223_(annotation, get, context) {
    {
        assert20223DecoratorType(context, ["getter"]);
    }
    const ann = annotation;
    const { addInitializer } = context;
    const key = getDecoratedMemberKey(context);
    let computedValues;
    // Defer ComputedValue creation until first access — avoids allocating
    // ComputedValues for getters that are never read on a given instance.
    // The factory is materialised by ObservableObjectAdministration on demand.
    function createComputedValue(target, adm) {
        const options = assign({}, ann.options_, { get, context: target });
        options.name
            || (options.name = `${adm.name_}.${context.name.toString()}`);
        return new ComputedValue(options);
    }
    addInitializer(function () {
        var _adm$lazyComputedKeys;
        const adm = asObservableObject(this)[$mobx];
        const target = this;
        // An override is not lazy: a super read would materialize it in place of the parent (#4660)
        if (
            adm.values_.has(key)
            || ((_adm$lazyComputedKeys = adm.lazyComputedKeys_) != null
                && _adm$lazyComputedKeys.delete(key))
        ) {
            adm.values_.set(key, createComputedValue(target, adm));
        } else {
            var _adm$lazyComputedKeys2;
            ((_adm$lazyComputedKeys2 = adm.lazyComputedKeys_) != null
                ? _adm$lazyComputedKeys2
                : (adm.lazyComputedKeys_ = new Map())
            ).set(key, () => createComputedValue(target, adm));
        }
    });
    return function () {
        const adm = this[$mobx];
        const observable = adm.values_.get(key);
        if (
            observable instanceof ComputedValue
            && observable.derivation !== get
        ) {
            var _computedValues;
            let computed =
                (_computedValues = computedValues) == null
                    ? void 0
                    : _computedValues.get(this);
            if (!computed) {
                var _computedValues2;
                computed = createComputedValue(this, adm);
                ((_computedValues2 = computedValues) != null
                    ? _computedValues2
                    : (computedValues = new WeakMap())
                ).set(this, computed);
            }
            return computed.get();
        }
        return adm.getObservablePropValue_(key);
    };
}
function assertComputedDescriptor(adm, { annotationType_ }, key, { get }) {
    if (!get) {
        die(
            `Cannot apply '${annotationType_}' to '${adm.name_}.${key.toString()}':`
                + `\n'${annotationType_}' can only be used on getter(+setter) properties.`,
        );
    }
}

function createObservableAnnotation(name, options) {
    return {
        annotationType_: name,
        options_: options,
        make_: make_$2,
        extend_: extend_$1,
    };
}
function make_$2(adm, key, descriptor) {
    return this.extend_(adm, key, descriptor, false) === null
        ? 0 /* MakeResult.Cancel */
        : 1; /* MakeResult.Break */
}
function extend_$1(adm, key, descriptor, proxyTrap) {
    var _this$options_$enhanc, _this$options_;
    assertObservableDescriptor(adm, this, key, descriptor);
    return adm.defineObservableProperty_(
        key,
        descriptor.value,
        (_this$options_$enhanc =
            (_this$options_ = this.options_) == null
                ? void 0
                : _this$options_.enhancer_) != null
            ? _this$options_$enhanc
            : deepEnhancer,
        proxyTrap,
    );
}
function decorateObservable20223_(annotation, desc, context) {
    {
        if (context.kind === "field") {
            throw die(
                `Please use \`@observable accessor ${String(context.name)}\` instead of \`@observable ${String(context.name)}\``,
            );
        }
        assert20223DecoratorType(context, ["accessor"]);
    }
    const ann = annotation;
    const { kind } = context;
    if (kind !== "accessor") {
        return;
    }
    const name = getDecoratedMemberKey(context);
    // Defer ObservableValue construction until first access. The factory is
    // materialised by ObservableObjectAdministration on demand, so unused
    // fields on wide classes never pay the per-instance allocation cost.
    function registerLazy(target, value) {
        var _adm$lazyObservableKe;
        const adm = asObservableObject(target)[$mobx];
        ((_adm$lazyObservableKe = adm.lazyObservableKeys_) != null
            ? _adm$lazyObservableKe
            : (adm.lazyObservableKeys_ = new Map())
        ).set(name, () => {
            var _ann$options_$enhance, _ann$options_;
            return new ObservableValue(
                value,
                (_ann$options_$enhance =
                    (_ann$options_ = ann.options_) == null
                        ? void 0
                        : _ann$options_.enhancer_) != null
                    ? _ann$options_$enhance
                    : deepEnhancer,
                `${adm.name_}.${context.name.toString()}`,
                false,
            );
        });
        return adm;
    }
    return {
        get() {
            var _this$$mobx;
            const adm =
                (_this$$mobx = this[$mobx]) != null
                    ? _this$$mobx
                    : registerLazy(this, desc.get.call(this));
            return adm.getObservablePropValue_(name);
        },
        set(value) {
            var _this$$mobx2;
            const adm =
                (_this$$mobx2 = this[$mobx]) != null
                    ? _this$$mobx2
                    : registerLazy(this, value);
            return adm.setObservablePropValue_(name, value);
        },
        init(value) {
            registerLazy(this, value);
            return value;
        },
    };
}
function assertObservableDescriptor(adm, { annotationType_ }, key, descriptor) {
    if (!("value" in descriptor)) {
        die(
            `Cannot apply '${annotationType_}' to '${adm.name_}.${key.toString()}':`
                + `\n'${annotationType_}' cannot be used on getter/setter properties`,
        );
    }
}

const AUTO = "true";
const autoAnnotation = /*#__PURE__*/ createAutoAnnotation();
function createAutoAnnotation(options) {
    return {
        annotationType_: AUTO,
        options_: options,
        make_: make_$1,
        extend_,
    };
}
// The auto annotation only depends on `deep` and `autoBind`, so share one instance per combination
// instead of allocating one for every object created with options
const autoAnnotations = [autoAnnotation];
function getAutoAnnotation(options) {
    var _autoAnnotations$idx;
    const deep = options.deep !== false;
    const autoBind = !!options.autoBind;
    const idx = (deep ? 0 : 1) | (autoBind ? 2 : 0);
    return (_autoAnnotations$idx = autoAnnotations[idx]) != null
        ? _autoAnnotations$idx
        : (autoAnnotations[idx] = createAutoAnnotation({ deep, autoBind }));
}
function make_$1(adm, key, descriptor, source) {
    var _this$options_3, _this$options_4;
    // getter -> computed
    if (descriptor.get) {
        return computed.make_(adm, key, descriptor, source);
    }
    // lone setter -> action setter
    if (descriptor.set) {
        // TODO make action applicable to setter and delegate to action.make_
        const set = isAction(descriptor.set)
            ? descriptor.set // See #4553
            : createAction(key.toString(), descriptor.set);
        // own
        if (source === adm.target_) {
            return adm.defineProperty_(key, {
                configurable: globalState.safeDescriptors
                    ? adm.isPlainObject_
                    : true,
                set,
            }) === null
                ? 0 /* MakeResult.Cancel */
                : 2; /* MakeResult.Continue */
        }
        // proto
        defineProperty(source, key, { configurable: true, set });
        return 2; /* MakeResult.Continue */
    }
    // function on proto -> autoAction/flow
    if (source !== adm.target_ && typeof descriptor.value === "function") {
        var _this$options_2;
        if (isGenerator(descriptor.value)) {
            var _this$options_;
            const flowAnnotation =
                (_this$options_ = this.options_) != null
                && _this$options_.autoBind
                    ? flowBound
                    : flow;
            return flowAnnotation.make_(adm, key, descriptor, source);
        }
        const actionAnnotation =
            (_this$options_2 = this.options_) != null
            && _this$options_2.autoBind
                ? autoActionBound
                : autoAction;
        return actionAnnotation.make_(adm, key, descriptor, source);
    }
    // other -> observable
    // Copy props from proto as well, see test:
    // "decorate should work with Object.create"
    let observableAnnotation =
        ((_this$options_3 = this.options_) == null
            ? void 0
            : _this$options_3.deep) === false
            ? observableRef
            : observable;
    // if function respect autoBind option
    if (
        typeof descriptor.value === "function"
        && (_this$options_4 = this.options_) != null
        && _this$options_4.autoBind
    ) {
        var _adm$proxy_;
        descriptor.value = descriptor.value.bind(
            (_adm$proxy_ = adm.proxy_) != null ? _adm$proxy_ : adm.target_,
        );
    }
    return observableAnnotation.make_(adm, key, descriptor, source);
}
function extend_(adm, key, descriptor, proxyTrap) {
    var _this$options_5, _this$options_6;
    // getter -> computed
    if (descriptor.get) {
        return computed.extend_(adm, key, descriptor, proxyTrap);
    }
    // lone setter -> action setter
    if (descriptor.set) {
        // TODO make action applicable to setter and delegate to action.extend_
        return adm.defineProperty_(
            key,
            {
                configurable: globalState.safeDescriptors
                    ? adm.isPlainObject_
                    : true,
                set: createAction(key.toString(), descriptor.set),
            },
            proxyTrap,
        );
    }
    // other -> observable
    // if function respect autoBind option
    if (
        typeof descriptor.value === "function"
        && (_this$options_5 = this.options_) != null
        && _this$options_5.autoBind
    ) {
        var _adm$proxy_2;
        descriptor.value = descriptor.value.bind(
            (_adm$proxy_2 = adm.proxy_) != null ? _adm$proxy_2 : adm.target_,
        );
    }
    let observableAnnotation =
        ((_this$options_6 = this.options_) == null
            ? void 0
            : _this$options_6.deep) === false
            ? observableRef
            : observable;
    return observableAnnotation.extend_(adm, key, descriptor, proxyTrap);
}

function createDecoratorAnnotation(annotation, decorate) {
    return assign(function decoratorAnnotation(value, context) {
        if (context && typeof context.kind === "string") {
            return decorate(annotation, value, context);
        }
        {
            die(`Invalid arguments for \`${annotation.annotationType_}\``);
        }
        return undefined;
    }, annotation);
}

const OBSERVABLE = "observable";
const OBSERVABLE_REF = "observableRef";
const OBSERVABLE_STRUCT = "observableStruct";
// Predefined bags of create observable options, to avoid allocating temporarily option objects
// in the majority of cases
const defaultCreateObservableOptions = {
    deep: true,
    name: undefined,
    defaultDecorator: undefined,
};
Object.freeze(defaultCreateObservableOptions);
function asCreateObservableOptions(thing) {
    return thing || defaultCreateObservableOptions;
}
const observableAnnotation =
    /*#__PURE__*/ createObservableAnnotation(OBSERVABLE);
const observableRefAnnotation = /*#__PURE__*/ createObservableAnnotation(
    OBSERVABLE_REF,
    { enhancer_: referenceEnhancer },
);
const observableStructAnnotation = /*#__PURE__*/ createObservableAnnotation(
    OBSERVABLE_STRUCT,
    { enhancer_: refStructEnhancer },
);
function createObservableDecoratorAnnotation(annotation) {
    return createDecoratorAnnotation(annotation, decorateObservable20223_);
}
function getEnhancerFromOptions(options) {
    return options.deep === true
        ? deepEnhancer
        : options.deep === false
          ? referenceEnhancer
          : getEnhancerFromAnnotation(options.defaultDecorator);
}
function getAnnotationFromOptions(options) {
    var _options$defaultDecor;
    return options
        ? (_options$defaultDecor = options.defaultDecorator) != null
            ? _options$defaultDecor
            : getAutoAnnotation(options)
        : undefined;
}
function getEnhancerFromAnnotation(annotation) {
    var _annotation$options_$, _annotation$options_;
    return !annotation
        ? deepEnhancer
        : (_annotation$options_$ =
                (_annotation$options_ = annotation.options_) == null
                    ? void 0
                    : _annotation$options_.enhancer_) != null
          ? _annotation$options_$
          : deepEnhancer;
}
/**
 * Turns an object, array or function into a reactive structure.
 * @param v the value which should become observable.
 */
function createObservable(v, arg2, arg3) {
    if (arg2 && typeof arg2.kind === "string") {
        return decorateObservable20223_(observableAnnotation, v, arg2);
    }
    // already observable - ignore
    if (isObservable(v)) {
        return v;
    }
    // plain object
    if (isPlainObject(v)) {
        return observable.object(v, arg2, arg3);
    }
    // Array
    if (isArray(v)) {
        return observable.array(v, arg2);
    }
    // Map
    if (isES6Map(v)) {
        return observable.map(v, arg2);
    }
    // Set
    if (isES6Set(v)) {
        return observable.set(v, arg2);
    }
    // other object - ignore
    if (typeof v === "object" && v !== null) {
        return v;
    }
    // anything else
    return observable.box(v, arg2);
}
const observableFactories = {
    box(value, options) {
        const o = asCreateObservableOptions(options);
        return new ObservableValue(
            value,
            getEnhancerFromOptions(o),
            o.name,
            true,
            o.equals,
        );
    },
    array(initialValues, options) {
        const o = asCreateObservableOptions(options);
        return createObservableArray(
            initialValues,
            getEnhancerFromOptions(o),
            o.name,
        );
    },
    map(initialValues, options) {
        const o = asCreateObservableOptions(options);
        return new ObservableMap(
            initialValues,
            getEnhancerFromOptions(o),
            o.name,
        );
    },
    set(initialValues, options) {
        const o = asCreateObservableOptions(options);
        return new ObservableSet(
            initialValues,
            getEnhancerFromOptions(o),
            o.name,
        );
    },
    object(props, annotations, options) {
        return initObservable(() =>
            extendObservable(
                asDynamicObservableObject({}, options),
                props,
                annotations,
            ),
        );
    },
};
const observableRef = /*#__PURE__*/ createObservableDecoratorAnnotation(
    observableRefAnnotation,
);
const observableStruct = /*#__PURE__*/ createObservableDecoratorAnnotation(
    observableStructAnnotation,
);
// eslint-disable-next-line
var observable = /*#__PURE__*/ assign(
    createObservable,
    observableAnnotation,
    observableFactories,
);

const COMPUTED = "computed";
const COMPUTED_STRUCT = "computedStruct";
function createComputedDecoratorAnnotation(annotation) {
    return createDecoratorAnnotation(annotation, decorateComputed20223_);
}
const computedAnnotation = /*#__PURE__*/ createComputedAnnotation(COMPUTED);
const computedStructAnnotation = /*#__PURE__*/ createComputedAnnotation(
    COMPUTED_STRUCT,
    { equals: compareStructural },
);
const computedStruct = /*#__PURE__*/ createComputedDecoratorAnnotation(
    computedStructAnnotation,
);
const computed = function computed(arg1, arg2) {
    if (arg2 && typeof arg2.kind === "string") {
        return decorateComputed20223_(computedAnnotation, arg1, arg2);
    }
    if (isPlainObject(arg1)) {
        // computed annotation with options
        return createComputedDecoratorAnnotation(
            createComputedAnnotation(COMPUTED, arg1),
        );
    }
    // computed(expr, options?)
    {
        if (!isFunction(arg1)) {
            die("First argument to `computed` should be an expression.");
        }
        if (isFunction(arg2)) {
            die(
                "A setter as second argument is no longer supported, use `{ set: fn }` option instead",
            );
        }
    }
    const opts = isPlainObject(arg2) ? arg2 : {};
    opts.get = arg1;
    opts.name || (opts.name = arg1.name || ""); /* for generated name */
    return new ComputedValue(opts);
};
assign(computed, computedAnnotation);

var _getDescriptor$config, _getDescriptor;
// we don't use globalState for these in order to avoid possible issues with multiple
// mobx versions
let currentActionId = 0;
let nextActionId = 1;
const isFunctionNameConfigurable =
    (_getDescriptor$config =
        (_getDescriptor = /*#__PURE__*/ getDescriptor(() => {}, "name")) == null
            ? void 0
            : _getDescriptor.configurable) != null
        ? _getDescriptor$config
        : false;
// we can safely recycle this object
const tmpNameDescriptor = {
    value: "action",
    configurable: true,
    writable: false,
    enumerable: false,
};
function createAction(actionName, fn, autoAction = false, ref) {
    {
        if (!isFunction(fn)) {
            die("`action` can only be invoked on functions");
        }
        if (typeof actionName !== "string" || !actionName) {
            die(`actions should have valid names, got: '${actionName}'`);
        }
    }
    function res() {
        return executeAction(
            actionName,
            autoAction,
            fn,
            ref || this,
            arguments,
        );
    }
    res.isMobxAction = true;
    res.toString = () => fn.toString();
    if (isFunctionNameConfigurable) {
        tmpNameDescriptor.value = actionName;
        defineProperty(res, "name", tmpNameDescriptor);
    }
    return res;
}
function executeAction(actionName, canRunAsDerivation, fn, scope, args) {
    const runInfo = _startAction(actionName, canRunAsDerivation, scope, args);
    try {
        return fn.apply(scope, args);
    } catch (err) {
        runInfo.error_ = err;
        throw err;
    } finally {
        _endAction(runInfo);
    }
}
function _startAction(
    actionName,
    canRunAsDerivation,
    // true for autoAction
    scope,
    args,
) {
    const notifySpy_ = isSpyEnabled() && !!actionName;
    let startTime_ = 0;
    if (notifySpy_) {
        startTime_ = Date.now();
        const flattenedArgs = args ? arrayFrom(args) : EMPTY_ARRAY;
        spyReportStart({
            type: ACTION,
            name: actionName,
            object: scope,
            arguments: flattenedArgs,
        });
    }
    const prevDerivation_ = globalState.trackingDerivation;
    const runAsAction = !canRunAsDerivation || !prevDerivation_;
    startBatch();
    let prevAllowStateChanges_ = globalState.allowStateChanges; // by default preserve previous allow
    if (runAsAction) {
        untrackedStart();
        {
            prevAllowStateChanges_ = allowStateChangesStart(true);
        }
    }
    const prevAllowStateReads_ = globalState.allowStateReads;
    {
        allowStateReadsStart(true);
    }
    const runInfo = {
        runAsAction_: runAsAction,
        prevDerivation_,
        prevAllowStateChanges_,
        prevAllowStateReads_,
        notifySpy_,
        startTime_,
        actionId_: nextActionId++,
        parentActionId_: currentActionId,
    };
    currentActionId = runInfo.actionId_;
    return runInfo;
}
function _endAction(runInfo) {
    if (currentActionId !== runInfo.actionId_) {
        die(30);
    }
    currentActionId = runInfo.parentActionId_;
    if (runInfo.error_ !== undefined) {
        globalState.suppressReactionErrors = true;
    }
    {
        allowStateChangesEnd(runInfo.prevAllowStateChanges_);
        allowStateReadsEnd(runInfo.prevAllowStateReads_);
    }
    endBatch();
    if (runInfo.runAsAction_) {
        untrackedEnd(runInfo.prevDerivation_);
    }
    if (runInfo.notifySpy_) {
        spyReportEnd({ time: Date.now() - runInfo.startTime_ });
    }
    globalState.suppressReactionErrors = false;
}
function allowStateChanges(allowStateChanges, func) {
    const prev = allowStateChangesStart(allowStateChanges);
    try {
        return func();
    } finally {
        allowStateChangesEnd(prev);
    }
}
function allowStateChangesStart(allowStateChanges) {
    const prev = globalState.allowStateChanges;
    globalState.allowStateChanges = allowStateChanges;
    return prev;
}
function allowStateChangesEnd(prev) {
    globalState.allowStateChanges = prev;
}

const CREATE = "create";
class ObservableValue extends Atom {
    constructor(
        value,
        enhancer_,
        name_ = "ObservableValue@" + getNextId(),
        notifySpy = true,
        equals_ = compareDefault,
    ) {
        super(name_);
        this.enhancer_ = void 0;
        this.name_ = void 0;
        this.equals_ = void 0;
        this.interceptors_ = void 0;
        this.changeListeners_ = void 0;
        this.value_ = void 0;
        this.dehancer = void 0;
        this.enhancer_ = enhancer_;
        this.name_ = name_;
        this.equals_ = equals_;
        this.value_ = enhancer_(value, undefined, name_);
        if (notifySpy && isSpyEnabled()) {
            // only notify spy if this is a stand-alone observable
            spyReport({
                type: CREATE,
                object: this,
                observableKind: "value",
                debugObjectName: this.name_,
                newValue: this.value_,
            });
        }
    }
    dehanceValue(value) {
        if (this.dehancer !== undefined) {
            return this.dehancer(value);
        }
        return value;
    }
    set(newValue) {
        const oldValue = this.value_;
        newValue = this.prepareNewValue_(newValue);
        if (newValue !== globalState.UNCHANGED) {
            const notifySpy = isSpyEnabled();
            if (notifySpy) {
                spyReportStart({
                    type: UPDATE,
                    object: this,
                    observableKind: "value",
                    debugObjectName: this.name_,
                    newValue,
                    oldValue,
                });
            }
            this.setNewValue_(newValue);
            if (notifySpy) {
                spyReportEnd();
            }
        }
    }
    prepareNewValue_(newValue) {
        checkIfStateModificationsAreAllowed(this);
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                object: this,
                type: UPDATE,
                newValue,
            });
            if (!change) {
                return globalState.UNCHANGED;
            }
            newValue = change.newValue;
        }
        // apply modifier
        newValue = this.enhancer_(newValue, this.value_, this.name_);
        return this.equals_(this.value_, newValue)
            ? globalState.UNCHANGED
            : newValue;
    }
    setNewValue_(newValue) {
        const oldValue = this.value_;
        this.value_ = newValue;
        this.reportChanged();
        if (hasListeners(this)) {
            notifyListeners(this, {
                observableKind: "value",
                debugObjectName: this.name_,
                type: UPDATE,
                object: this,
                newValue,
                oldValue,
            });
        }
    }
    get() {
        this.reportObserved();
        return this.dehanceValue(this.value_);
    }
    raw() {
        // used by MST ot get undehanced value
        return this.value_;
    }
    toJSON() {
        return this.get();
    }
    toString() {
        return `${this.name_}[${this.value_}]`;
    }
    valueOf() {
        return toPrimitive(this.get());
    }
    [Symbol.toPrimitive]() {
        return this.valueOf();
    }
}

class ComputedValue {
    /**
     * Create a new computed value based on a function expression.
     *
     * The `name` property is for debug purposes only.
     *
     * The `equals` property specifies the comparer function used to determine if a newly produced
     * value differs from the previous value. Structural comparison can be convenient if you always
     * produce a new aggregated object and don't want to notify observers if it is structurally the same.
     * This is useful for working with vectors, mouse coordinates etc.
     */
    constructor(options) {
        this.dependenciesState_ = -1; /* IDerivationState_.NOT_TRACKING_ */
        this.observing_ = [];
        // nodes we are looking at. Our value depends on these nodes
        this.newObserving_ = null;
        // during tracking it's an array with new observed observers
        // Lazily allocated on first observer - see Atom.observers_.
        this.observers_ = null;
        this.runId_ = 0;
        this.lastAccessedBy_ = 0;
        this.lowestObserverState_ = 0; /* IDerivationState_.UP_TO_DATE_ */
        this.unboundDepsCount_ = 0;
        this.value_ = new CaughtException(null);
        this.name_ = void 0;
        this.flags_ = 0b00000;
        this.derivation = void 0;
        // N.B: unminified as it is used by MST
        this.setter_ = void 0;
        this.scope_ = void 0;
        this.equals_ = void 0;
        this.requiresReaction_ = void 0;
        this.keepAlive_ = void 0;
        this.onBOL = void 0;
        this.onBUOL = void 0;
        if (!options.get) {
            die(31);
        }
        this.derivation = options.get;
        this.name_ = options.name || "ComputedValue@" + getNextId();
        if (options.set) {
            this.setter_ = createAction(this.name_ + "-setter", options.set);
        }
        this.equals_ = options.equals || compareDefault;
        this.scope_ = options.context;
        this.requiresReaction_ = options.requiresReaction;
        this.keepAlive_ = !!options.keepAlive;
    }
    onBecomeStale_() {
        propagateMaybeChanged(this);
    }
    onBO() {
        if (this.onBOL) {
            this.onBOL.forEach(listener => listener());
        }
    }
    onBUO() {
        if (this.onBUOL) {
            this.onBUOL.forEach(listener => listener());
        }
    }
    // to check for cycles
    get isComputing() {
        return getFlag(this.flags_, 1 /* ComputedValueFlags.isComputing */);
    }
    set isComputing(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            1 /* ComputedValueFlags.isComputing */,
            newValue,
        );
    }
    get isRunningSetter() {
        return getFlag(this.flags_, 2 /* ComputedValueFlags.isRunningSetter */);
    }
    set isRunningSetter(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            2 /* ComputedValueFlags.isRunningSetter */,
            newValue,
        );
    }
    get isBeingObserved() {
        return getFlag(this.flags_, 4 /* ComputedValueFlags.isBeingObserved */);
    }
    set isBeingObserved(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            4 /* ComputedValueFlags.isBeingObserved */,
            newValue,
        );
    }
    get isPendingUnobservation() {
        return getFlag(
            this.flags_,
            8 /* ComputedValueFlags.isPendingUnobservation */,
        );
    }
    set isPendingUnobservation(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            8 /* ComputedValueFlags.isPendingUnobservation */,
            newValue,
        );
    }
    get diffValue() {
        return getFlag(this.flags_, 16 /* ComputedValueFlags.diffValue */)
            ? 1
            : 0;
    }
    set diffValue(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            16 /* ComputedValueFlags.diffValue */,
            newValue === 1 ? true : false,
        );
    }
    /**
     * Returns the current value of this computed value.
     * Will evaluate its computation first if needed.
     */
    get() {
        if (this.isComputing) {
            die(32, this.name_, this.derivation);
        }
        if (
            globalState.inBatch === 0
            // !globalState.trackingDerivatpion &&
            && (!this.observers_ || this.observers_.size === 0)
            && !this.keepAlive_
        ) {
            if (shouldCompute(this)) {
                this.warnAboutUntrackedRead_();
                startBatch(); // See perf test 'computed memoization'
                this.value_ = this.computeValue_(false);
                endBatch();
            }
        } else {
            const wasBeingObserved = this.isBeingObserved;
            reportObserved(this);
            if (shouldCompute(this)) {
                let prevTrackingContext = globalState.trackingContext;
                if (
                    !prevTrackingContext
                    && (this.keepAlive_ || this.isBeingObserved)
                ) {
                    // An observed or keep-alive computed can be recomputed by an untracked
                    // read, for example from inside an action. Its dependencies are still
                    // transitively observed and must fire their lifecycle hooks
                    globalState.trackingContext = this;
                }
                if (this.trackAndCompute()) {
                    propagateChangeConfirmed(this);
                }
                globalState.trackingContext = prevTrackingContext;
            } else if (!wasBeingObserved && this.isBeingObserved) {
                // We just became observed while serving a cached value, so the getter
                // won't run and won't re-report our dependencies. Cascade to them. #4547
                this.observing_.forEach(markObserved);
            }
        }
        const result = this.value_;
        if (isCaughtException(result)) {
            throw result.cause;
        }
        return result;
    }
    set(value) {
        if (this.setter_) {
            if (this.isRunningSetter) {
                die(33, this.name_);
            }
            this.isRunningSetter = true;
            try {
                this.setter_.call(this.scope_, value);
            } finally {
                this.isRunningSetter = false;
            }
        } else {
            die(34, this.name_);
        }
    }
    trackAndCompute() {
        // N.B: unminified as it is used by MST
        const oldValue = this.value_;
        const wasSuspended =
            /* see #1208 */ this.dependenciesState_
            === -1; /* IDerivationState_.NOT_TRACKING_ */
        const newValue = this.computeValue_(true);
        const changed =
            wasSuspended
            || isCaughtException(oldValue)
            || isCaughtException(newValue)
            || !this.equals_(oldValue, newValue);
        if (changed) {
            this.value_ = newValue;
            if (isSpyEnabled()) {
                spyReport({
                    observableKind: "computed",
                    debugObjectName: this.name_,
                    object: this.scope_,
                    type: "update",
                    oldValue,
                    newValue,
                });
            }
        }
        return changed;
    }
    computeValue_(track) {
        this.isComputing = true;
        // don't allow state changes during computation
        const prev = allowStateChangesStart(false);
        let res;
        if (track) {
            res = trackDerivedFunction(this, this.derivation, this.scope_);
        } else {
            if (globalState.disableErrorBoundaries === true) {
                res = this.derivation.call(this.scope_);
            } else {
                try {
                    res = this.derivation.call(this.scope_);
                } catch (e) {
                    res = new CaughtException(e);
                }
            }
        }
        {
            allowStateChangesEnd(prev);
        }
        this.isComputing = false;
        return res;
    }
    suspend_() {
        if (!this.keepAlive_) {
            clearObserving(this);
            this.value_ = undefined; // don't hold on to computed value!
        }
    }
    warnAboutUntrackedRead_() {
        if (
            typeof this.requiresReaction_ === "boolean"
                ? this.requiresReaction_
                : globalState.computedRequiresReaction
        ) {
            console.warn(
                `[mobx] Computed value '${this.name_}' is being read outside a reactive context. Doing a full recompute.`,
            );
        }
    }
    toString() {
        return `${this.name_}[${this.derivation.toString()}]`;
    }
    valueOf() {
        return toPrimitive(this.get());
    }
    [Symbol.toPrimitive]() {
        return this.valueOf();
    }
}
const isComputedValue = /*#__PURE__*/ createInstanceofPredicate(
    "ComputedValue",
    ComputedValue,
);

class CaughtException {
    constructor(cause) {
        this.cause = void 0;
        this.cause = cause;
        // Empty
    }
}
function isCaughtException(e) {
    return e instanceof CaughtException;
}
/**
 * Finds out whether any dependency of the derivation has actually changed.
 * If dependenciesState is 1 then it will recalculate dependencies,
 * if any dependency changed it will propagate it by changing dependenciesState to 2.
 *
 * By iterating over the dependencies in the same order that they were reported and
 * stopping on the first change, all the recalculations are only called for ComputedValues
 * that will be tracked by derivation. That is because we assume that if the first x
 * dependencies of the derivation doesn't change then the derivation should run the same way
 * up until accessing x-th dependency.
 */
function shouldCompute(derivation) {
    switch (derivation.dependenciesState_) {
        case 0 /* IDerivationState_.UP_TO_DATE_ */:
            return false;
        case -1 /* IDerivationState_.NOT_TRACKING_ */:
        case 2 /* IDerivationState_.STALE_ */:
            return true;
        case 1 /* IDerivationState_.POSSIBLY_STALE_ */: {
            // state propagation can occur outside of action/reactive context #2195
            const prevAllowStateReads = allowStateReadsStart(true);
            const prevUntracked = untrackedStart(); // no need for those computeds to be reported, they will be picked up in trackDerivedFunction.
            const obs = derivation.observing_,
                l = obs.length;
            for (let i = 0; i < l; i++) {
                const obj = obs[i];
                if (isComputedValue(obj)) {
                    if (globalState.disableErrorBoundaries) {
                        obj.get();
                    } else {
                        try {
                            obj.get();
                        } catch (e) {
                            // we are not interested in the value *or* exception at this moment, but if there is one, notify all
                            untrackedEnd(prevUntracked);
                            {
                                allowStateReadsEnd(prevAllowStateReads);
                            }
                            return true;
                        }
                    }
                    // if ComputedValue `obj` actually changed it will be computed and propagated to its observers.
                    // and `derivation` is an observer of `obj`
                    // invariantShouldCompute(derivation)
                    if (
                        derivation.dependenciesState_
                        === 2 /* IDerivationState_.STALE_ */
                    ) {
                        untrackedEnd(prevUntracked);
                        {
                            allowStateReadsEnd(prevAllowStateReads);
                        }
                        return true;
                    }
                }
            }
            changeDependenciesStateTo0(derivation);
            untrackedEnd(prevUntracked);
            {
                allowStateReadsEnd(prevAllowStateReads);
            }
            return false;
        }
    }
}
function checkIfStateModificationsAreAllowed(atom) {
    const hasObservers = !!atom.observers_ && atom.observers_.size > 0;
    // Should not be possible to change observed state outside strict mode, except during initialization, see #563
    if (
        !globalState.allowStateChanges
        && (hasObservers || globalState.enforceActions === "always")
    ) {
        console.warn(
            "[MobX] "
                + (globalState.enforceActions
                    ? "Since strict-mode is enabled, changing (observed) observable values without using an action is not allowed. Tried to modify: "
                    : "Side effects like changing state are not allowed at this point. Are you trying to modify state from, for example, a computed value or the render function of a React component? You can wrap side effects in 'runInAction' (or decorate functions with 'action') if needed. Tried to modify: ")
                + atom.name_,
        );
    }
}
function checkIfStateReadsAreAllowed(observable) {
    if (
        !globalState.allowStateReads
        && globalState.observableRequiresReaction
    ) {
        console.warn(
            `[mobx] Observable '${observable.name_}' being read outside a reactive context.`,
        );
    }
}
/**
 * Executes the provided function `f` and tracks which observables are being accessed.
 * The tracking information is stored on the `derivation` object and the derivation is registered
 * as observer of any of the accessed observables.
 */
function trackDerivedFunction(derivation, f, context) {
    const prevAllowStateReads = allowStateReadsStart(true);
    changeDependenciesStateTo0(derivation);
    // Preallocate array; will be trimmed by bindDependencies.
    derivation.newObserving_ = new Array(
        // Reserve constant space for initial dependencies, dynamic space otherwise.
        // See https://github.com/mobxjs/mobx/pull/3833
        derivation.runId_ === 0 ? 100 : derivation.observing_.length,
    );
    derivation.unboundDepsCount_ = 0;
    derivation.runId_ = ++globalState.runId;
    const prevTracking = globalState.trackingDerivation;
    globalState.trackingDerivation = derivation;
    globalState.inBatch++;
    let result;
    if (globalState.disableErrorBoundaries === true) {
        result = f.call(context);
    } else {
        try {
            result = f.call(context);
        } catch (e) {
            result = new CaughtException(e);
        }
    }
    globalState.inBatch--;
    globalState.trackingDerivation = prevTracking;
    bindDependencies(derivation);
    warnAboutDerivationWithoutDependencies(derivation);
    {
        allowStateReadsEnd(prevAllowStateReads);
    }
    return result;
}
function warnAboutDerivationWithoutDependencies(derivation) {
    if (derivation.observing_.length !== 0) {
        return;
    }
    if (
        typeof derivation.requiresObservable_ === "boolean"
            ? derivation.requiresObservable_
            : globalState.reactionRequiresObservable
    ) {
        console.warn(
            `[mobx] Derivation '${derivation.name_}' is created/updated without reading any observable value.`,
        );
    }
}
/**
 * diffs newObserving with observing.
 * update observing to be newObserving with unique observables
 * notify observers that become observed/unobserved
 */
function bindDependencies(derivation) {
    // invariant(derivation.dependenciesState !== IDerivationState.NOT_TRACKING, "INTERNAL ERROR bindDependencies expects derivation.dependenciesState !== -1");
    const prevObserving = derivation.observing_;
    const observing = (derivation.observing_ = derivation.newObserving_);
    let lowestNewObservingDerivationState = 0; /* IDerivationState_.UP_TO_DATE_ */
    // Go through all new observables and check diffValue: (this list can contain duplicates):
    //   0: first occurrence, change to 1 and keep it
    //   1: extra occurrence, drop it
    let i0 = 0,
        l = derivation.unboundDepsCount_;
    for (let i = 0; i < l; i++) {
        const dep = observing[i];
        if (dep.diffValue === 0) {
            dep.diffValue = 1;
            if (i0 !== i) {
                observing[i0] = dep;
            }
            i0++;
        }
        // Upcast is 'safe' here, because if dep is IObservable, `dependenciesState` will be undefined,
        // not hitting the condition
        if (dep.dependenciesState_ > lowestNewObservingDerivationState) {
            lowestNewObservingDerivationState = dep.dependenciesState_;
        }
    }
    observing.length = i0;
    derivation.newObserving_ = null; // newObserving shouldn't be needed outside tracking (statement moved down to work around FF bug, see #614)
    // Go through all old observables and check diffValue: (it is unique after last bindDependencies)
    //   0: it's not in new observables, unobserve it
    //   1: it keeps being observed, don't want to notify it. change to 0
    l = prevObserving.length;
    while (l--) {
        const dep = prevObserving[l];
        if (dep.diffValue === 0) {
            removeObserver(dep, derivation);
        }
        dep.diffValue = 0;
    }
    // Go through all new observables and check diffValue: (now it should be unique)
    //   0: it was set to 0 in last loop. don't need to do anything.
    //   1: it wasn't observed, let's observe it. set back to 0
    while (i0--) {
        const dep = observing[i0];
        if (dep.diffValue === 1) {
            dep.diffValue = 0;
            addObserver(dep, derivation);
        }
    }
    // Some new observed derivations may become stale during this derivation computation
    // so they have had no chance to propagate staleness (#916)
    if (
        lowestNewObservingDerivationState
        !== 0 /* IDerivationState_.UP_TO_DATE_ */
    ) {
        derivation.dependenciesState_ = lowestNewObservingDerivationState;
        derivation.onBecomeStale_();
    }
}
function clearObserving(derivation) {
    // invariant(globalState.inBatch > 0, "INTERNAL ERROR clearObserving should be called only inside batch");
    const obs = derivation.observing_;
    derivation.observing_ = [];
    let i = obs.length;
    while (i--) {
        removeObserver(obs[i], derivation);
    }
    derivation.dependenciesState_ = -1; /* IDerivationState_.NOT_TRACKING_ */
}
function untracked(action) {
    const prev = untrackedStart();
    try {
        return action();
    } finally {
        untrackedEnd(prev);
    }
}
function untrackedStart() {
    const prev = globalState.trackingDerivation;
    globalState.trackingDerivation = null;
    return prev;
}
function untrackedEnd(prev) {
    globalState.trackingDerivation = prev;
}
function allowStateReadsStart(allowStateReads) {
    const prev = globalState.allowStateReads;
    globalState.allowStateReads = allowStateReads;
    return prev;
}
function allowStateReadsEnd(prev) {
    globalState.allowStateReads = prev;
}
/**
 * needed to keep `lowestObserverState` correct. when changing from (2 or 1) to 0
 *
 */
function changeDependenciesStateTo0(derivation) {
    if (
        derivation.dependenciesState_ === 0 /* IDerivationState_.UP_TO_DATE_ */
    ) {
        return;
    }
    derivation.dependenciesState_ = 0; /* IDerivationState_.UP_TO_DATE_ */
    const obs = derivation.observing_;
    let i = obs.length;
    while (i--) {
        obs[i].lowestObserverState_ = 0; /* IDerivationState_.UP_TO_DATE_ */
    }
}

const MOBX_GLOBALS_VERSION = 7;
class MobXGlobals {
    constructor() {
        /**
         * MobXGlobals version.
         * MobX compatiblity with other versions loaded in memory as long as this version matches.
         * It indicates that the global state still stores similar information
         *
         * N.B: this version is unrelated to the package version of MobX, and is only the version of the
         * internal state storage of MobX, and can be the same across many different package versions
         */
        this.version = MOBX_GLOBALS_VERSION;
        /**
         * globally unique token to signal unchanged
         */
        this.UNCHANGED = {};
        /**
         * Currently running derivation
         */
        this.trackingDerivation = null;
        /**
         * Currently running reaction. This determines if we currently have a reactive context.
         * (Tracking derivation is also set for temporal tracking of computed values inside actions,
         * but trackingReaction can only be set by a form of Reaction)
         */
        this.trackingContext = null;
        /**
         * Each time a derivation is tracked, it is assigned a unique run-id
         */
        this.runId = 0;
        /**
         * 'guid' for general purpose. Will be persisted amongst resets.
         */
        this.mobxGuid = 0;
        /**
         * Are we in a batch block? (and how many of them)
         */
        this.inBatch = 0;
        /**
         * Observables that don't have observers anymore, and are about to be
         * suspended, unless somebody else accesses it in the same batch
         *
         * @type {IObservable[]}
         */
        this.pendingUnobservations = [];
        /**
         * List of scheduled, not yet executed, reactions.
         */
        this.pendingReactions = [];
        /**
         * Are we currently processing reactions?
         */
        this.isRunningReactions = false;
        /**
         * Are we currently draining pendingUnobservations in endBatch?
         * An onBecomeUnobserved handler can dispose a Reaction, which calls
         * startBatch/endBatch again; this guards against re-entering the same
         * drain loop recursively (see endBatch in observable.ts).
         */
        this.isRunningUnobservations = false;
        /**
         * Is it allowed to change observables at this point?
         * In general, MobX doesn't allow that when running computations and React.render.
         * To ensure that those functions stay pure.
         */
        this.allowStateChanges = false;
        /**
         * Is it allowed to read observables at this point?
         * Used to hold the state needed for `observableRequiresReaction`
         */
        this.allowStateReads = true;
        /**
         * If strict mode is enabled, state changes are by default not allowed
         */
        this.enforceActions = true;
        /**
         * Spy callbacks
         */
        this.spyListeners = [];
        /**
         * Globally attached error handlers that react specifically to errors in reactions
         */
        this.globalReactionErrorHandlers = [];
        /**
         * Warn if computed values are accessed outside a reactive context
         */
        this.computedRequiresReaction = false;
        /**
         * (Experimental)
         * Warn if you try to create to derivation / reactive context without accessing any observable.
         */
        this.reactionRequiresObservable = false;
        /**
         * (Experimental)
         * Warn if observables are accessed outside a reactive context
         */
        this.observableRequiresReaction = false;
        /*
         * Don't catch and rethrow exceptions. This is useful for inspecting the state of
         * the stack when an exception occurs while debugging.
         */
        this.disableErrorBoundaries = false;
        /*
         * If true, we are already handling an exception in an action. Any errors in reactions should be suppressed, as
         * they are not the cause, see: https://github.com/mobxjs/mobx/issues/1836
         */
        this.suppressReactionErrors = false;
        /**
         * False forces all object's descriptors to
         * writable: true
         * configurable: true
         */
        this.safeDescriptors = true;
    }
}
let canMergeGlobalState = true;
let isolateCalled = false;
let globalState = /*#__PURE__*/ (function () {
    let global = globalThis;
    if (global.__mobxInstanceCount > 0 && !global.__mobxGlobals) {
        canMergeGlobalState = false;
    }
    if (
        global.__mobxGlobals
        && global.__mobxGlobals.version !== MOBX_GLOBALS_VERSION
    ) {
        canMergeGlobalState = false;
    }
    if (!canMergeGlobalState) {
        // Because this is a IIFE we need to let isolateCalled a chance to change
        // so we run it after the event loop completed at least 1 iteration
        setTimeout(() => {
            if (!isolateCalled) {
                die(35);
            }
        }, 1);
        return new MobXGlobals();
    } else if (global.__mobxGlobals) {
        global.__mobxInstanceCount += 1;
        if (!global.__mobxGlobals.UNCHANGED) {
            global.__mobxGlobals.UNCHANGED = {};
        } // make merge backward compatible
        return global.__mobxGlobals;
    } else {
        global.__mobxInstanceCount = 1;
        return (global.__mobxGlobals = /*#__PURE__*/ new MobXGlobals());
    }
})();
function isolateGlobalState() {
    if (
        globalState.pendingReactions.length
        || globalState.inBatch
        || globalState.isRunningReactions
    ) {
        die(36);
    }
    isolateCalled = true;
    if (canMergeGlobalState) {
        let global = globalThis;
        if (--global.__mobxInstanceCount === 0) {
            global.__mobxGlobals = undefined;
        }
        globalState = new MobXGlobals();
    }
}
// function invariantObservers(observable: IObservable) {
//     const list = observable.observers
//     const map = observable.observersIndexes
//     const l = list.length
//     for (let i = 0; i < l; i++) {
//         const id = list[i].__mapid
//         if (i) {
//             invariant(map[id] === i, "INTERNAL ERROR maps derivation.__mapid to index in list") // for performance
//         } else {
//             invariant(!(id in map), "INTERNAL ERROR observer on index 0 shouldn't be held in map.") // for performance
//         }
//     }
//     invariant(
//         list.length === 0 || Object.keys(map).length === list.length - 1,
//         "INTERNAL ERROR there is no junk in map"
//     )
// }
function addObserver(observable, node) {
    var _observable$observers2;
    ((_observable$observers2 = observable.observers_) != null
        ? _observable$observers2
        : (observable.observers_ = new Set())
    ).add(node);
    if (observable.lowestObserverState_ > node.dependenciesState_) {
        observable.lowestObserverState_ = node.dependenciesState_;
    }
    // invariantObservers(observable);
    // invariant(observable._observers.indexOf(node) !== -1, "INTERNAL ERROR didn't add node");
}
function removeObserver(observable, node) {
    // invariant(globalState.inBatch > 0, "INTERNAL ERROR, remove should be called only inside batch");
    // invariant(observable._observers.indexOf(node) !== -1, "INTERNAL ERROR remove already removed node");
    // invariantObservers(observable);
    const observers = observable.observers_;
    if (!observers) {
        return;
    }
    observers.delete(node);
    if (observers.size === 0) {
        // deleting last observer
        queueForUnobservation(observable);
    }
    // invariantObservers(observable);
    // invariant(observable._observers.indexOf(node) === -1, "INTERNAL ERROR remove already removed node2");
}
function queueForUnobservation(observable) {
    if (observable.isPendingUnobservation === false) {
        // invariant(observable._observers.length === 0, "INTERNAL ERROR, should only queue for unobservation unobserved observables");
        observable.isPendingUnobservation = true;
        globalState.pendingUnobservations.push(observable);
    }
}
/**
 * Batch starts a transaction, at least for purposes of memoizing ComputedValues when nothing else does.
 * During a batch `onBecomeUnobserved` will be called at most once per observable.
 * Avoids unnecessary recalculations.
 */
function startBatch() {
    globalState.inBatch++;
}
function endBatch() {
    if (--globalState.inBatch === 0) {
        runReactions();
        // the batch is actually about to finish, all unobserving should happen here.
        // Guard against re-entering this loop: an onBUO handler can dispose a Reaction,
        // which calls startBatch/endBatch again while we're still iterating. Bail out of
        // the nested call instead of recursing; the outer loop re-reads list.length on
        // every iteration, so it picks up anything the nested dispose() pushes onto the
        // same pendingUnobservations array.
        if (
            !globalState.isRunningUnobservations
            && globalState.pendingUnobservations.length > 0
        ) {
            runPendingUnobservations();
        }
    }
}
// Only called when there is something to unobserve, so the common endBatch() skips the
// try/finally and the pendingUnobservations reallocation entirely
function runPendingUnobservations() {
    globalState.isRunningUnobservations = true;
    try {
        const list = globalState.pendingUnobservations;
        for (let i = 0; i < list.length; i++) {
            const observable = list[i];
            observable.isPendingUnobservation = false;
            if (!observable.observers_ || observable.observers_.size === 0) {
                // release the empty Set so unobserved atoms don't keep paying for it
                observable.observers_ = null;
                if (observable.isBeingObserved) {
                    // if this observable had reactive observers, trigger the hooks
                    observable.isBeingObserved = false;
                    observable.onBUO();
                }
                if (observable instanceof ComputedValue) {
                    // computed values are automatically teared down when the last observer leaves
                    // this process happens recursively, this computed might be the last observabe of another, etc..
                    observable.suspend_();
                }
            }
        }
        globalState.pendingUnobservations = [];
    } finally {
        // Always release the guard, even if an onBUO handler (user code) threw,
        // otherwise every future endBatch() would see isRunningUnobservations
        // stuck true and silently stop draining pendingUnobservations forever.
        globalState.isRunningUnobservations = false;
    }
}
/**
 * Marks an observable as observed, cascading into the dependencies of a ComputedValue.
 * Unobservation already cascades (`suspend_` -> `clearObserving`), observation normally
 * only does so by accident: a newly observed computed usually recomputes and re-reports
 * its dependencies. When it serves a cached value instead nothing re-reports them, so the
 * transition has to be propagated by hand. See #4547.
 */
function markObserved(observable) {
    var _observable$observing;
    if (observable.isBeingObserved) {
        return;
    }
    observable.isBeingObserved = true;
    observable.onBO();
    // No queueForUnobservation here: the observer links already exist, so the regular
    // suspend_ -> clearObserving -> removeObserver teardown still delivers the onBUO.
    (_observable$observing = observable.observing_) == null
        || _observable$observing.forEach(markObserved);
}
function reportObserved(observable) {
    checkIfStateReadsAreAllowed(observable);
    const derivation = globalState.trackingDerivation;
    if (derivation !== null) {
        /**
         * Simple optimization, give each derivation run an unique id (runId)
         * Check if last time this observable was accessed the same runId is used
         * if this is the case, the relation is already known
         */
        if (derivation.runId_ !== observable.lastAccessedBy_) {
            observable.lastAccessedBy_ = derivation.runId_;
            // Tried storing newObserving, or observing, or both as Set, but performance didn't come close...
            derivation.newObserving_[derivation.unboundDepsCount_++] =
                observable;
            if (!observable.isBeingObserved && globalState.trackingContext) {
                observable.isBeingObserved = true;
                observable.onBO();
            }
        }
        return observable.isBeingObserved;
    } else if (
        (!observable.observers_ || observable.observers_.size === 0)
        && globalState.inBatch > 0
    ) {
        queueForUnobservation(observable);
    }
    return false;
}
// function invariantLOS(observable: IObservable, msg: string) {
//     // it's expensive so better not run it in produciton. but temporarily helpful for testing
//     const min = getObservers(observable).reduce((a, b) => Math.min(a, b.dependenciesState), 2)
//     if (min >= observable.lowestObserverState) return // <- the only assumption about `lowestObserverState`
//     throw new Error(
//         "lowestObserverState is wrong for " +
//             msg +
//             " because " +
//             min +
//             " < " +
//             observable.lowestObserverState
//     )
// }
/**
 * NOTE: current propagation mechanism will in case of self reruning autoruns behave unexpectedly
 * It will propagate changes to observers from previous run
 * It's hard or maybe impossible (with reasonable perf) to get it right with current approach
 * Hopefully self reruning autoruns aren't a feature people should depend on
 * Also most basic use cases should be ok
 */
// Called by Atom when its value changes
function propagateChanged(observable) {
    var _observable$observers3;
    // invariantLOS(observable, "changed start");
    if (observable.lowestObserverState_ === 2 /* IDerivationState_.STALE_ */) {
        return;
    }
    observable.lowestObserverState_ = 2; /* IDerivationState_.STALE_ */
    // Ideally we use for..of here, but the downcompiled version is really slow...
    (_observable$observers3 = observable.observers_) == null
        || _observable$observers3.forEach(d => {
            if (
                d.dependenciesState_ === 0 /* IDerivationState_.UP_TO_DATE_ */
            ) {
                d.onBecomeStale_();
            }
            d.dependenciesState_ = 2; /* IDerivationState_.STALE_ */
        });
    // invariantLOS(observable, "changed end");
}
// Called by ComputedValue when it recalculate and its value changed
function propagateChangeConfirmed(observable) {
    var _observable$observers4;
    // invariantLOS(observable, "confirmed start");
    if (observable.lowestObserverState_ === 2 /* IDerivationState_.STALE_ */) {
        return;
    }
    observable.lowestObserverState_ = 2; /* IDerivationState_.STALE_ */
    (_observable$observers4 = observable.observers_) == null
        || _observable$observers4.forEach(d => {
            if (
                d.dependenciesState_
                === 1 /* IDerivationState_.POSSIBLY_STALE_ */
            ) {
                d.dependenciesState_ = 2; /* IDerivationState_.STALE_ */
            } else if (
                d.dependenciesState_ === 0 /* IDerivationState_.UP_TO_DATE_ */ // this happens during computing of `d`, just keep lowestObserverState up to date.
            ) {
                observable.lowestObserverState_ = 0; /* IDerivationState_.UP_TO_DATE_ */
            }
        });
    // invariantLOS(observable, "confirmed end");
}
// Used by computed when its dependency changed, but we don't wan't to immediately recompute.
function propagateMaybeChanged(observable) {
    var _observable$observers5;
    // invariantLOS(observable, "maybe start");
    if (
        observable.lowestObserverState_
        !== 0 /* IDerivationState_.UP_TO_DATE_ */
    ) {
        return;
    }
    observable.lowestObserverState_ = 1; /* IDerivationState_.POSSIBLY_STALE_ */
    (_observable$observers5 = observable.observers_) == null
        || _observable$observers5.forEach(d => {
            if (
                d.dependenciesState_ === 0 /* IDerivationState_.UP_TO_DATE_ */
            ) {
                d.dependenciesState_ = 1; /* IDerivationState_.POSSIBLY_STALE_ */
                d.onBecomeStale_();
            }
        });
    // invariantLOS(observable, "maybe end");
}

class Reaction {
    constructor(
        name_ = "Reaction@" + getNextId(),
        onInvalidate_,
        errorHandler_,
        requiresObservable_,
    ) {
        this.name_ = void 0;
        this.onInvalidate_ = void 0;
        this.errorHandler_ = void 0;
        this.requiresObservable_ = void 0;
        this.observing_ = [];
        // nodes we are looking at. Our value depends on these nodes
        this.newObserving_ = [];
        this.dependenciesState_ = -1; /* IDerivationState_.NOT_TRACKING_ */
        this.runId_ = 0;
        this.unboundDepsCount_ = 0;
        this.flags_ = 0b00000;
        this.removeAbortListener_ = undefined;
        this.name_ = name_;
        this.onInvalidate_ = onInvalidate_;
        this.errorHandler_ = errorHandler_;
        this.requiresObservable_ = requiresObservable_;
    }
    get isDisposed() {
        return getFlag(this.flags_, 1 /* ReactionFlags.isDisposed */);
    }
    set isDisposed(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            1 /* ReactionFlags.isDisposed */,
            newValue,
        );
    }
    get isScheduled() {
        return getFlag(this.flags_, 2 /* ReactionFlags.isScheduled */);
    }
    set isScheduled(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            2 /* ReactionFlags.isScheduled */,
            newValue,
        );
    }
    get isTrackPending() {
        return getFlag(this.flags_, 4 /* ReactionFlags.isTrackPending */);
    }
    set isTrackPending(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            4 /* ReactionFlags.isTrackPending */,
            newValue,
        );
    }
    get isRunning() {
        return getFlag(this.flags_, 8 /* ReactionFlags.isRunning */);
    }
    set isRunning(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            8 /* ReactionFlags.isRunning */,
            newValue,
        );
    }
    get diffValue() {
        return getFlag(this.flags_, 16 /* ReactionFlags.diffValue */) ? 1 : 0;
    }
    set diffValue(newValue) {
        this.flags_ = setFlag(
            this.flags_,
            16 /* ReactionFlags.diffValue */,
            newValue === 1 ? true : false,
        );
    }
    onBecomeStale_() {
        this.schedule_();
    }
    schedule_() {
        if (!this.isScheduled) {
            this.isScheduled = true;
            globalState.pendingReactions.push(this);
            runReactions();
        }
    }
    /**
     * internal, use schedule() if you intend to kick off a reaction
     */
    runReaction_() {
        if (!this.isDisposed) {
            startBatch();
            this.isScheduled = false;
            const prev = globalState.trackingContext;
            globalState.trackingContext = this;
            if (shouldCompute(this)) {
                this.isTrackPending = true;
                try {
                    this.onInvalidate_();
                    if (
                        "development" !== "production"
                        && this.isTrackPending
                        && isSpyEnabled()
                    ) {
                        // onInvalidate didn't trigger track right away..
                        spyReport({
                            name: this.name_,
                            type: "scheduled-reaction",
                        });
                    }
                } catch (e) {
                    this.reportExceptionInDerivation_(e);
                }
            }
            globalState.trackingContext = prev;
            endBatch();
        }
    }
    track(fn) {
        if (this.isDisposed) {
            return;
            // console.warn("Reaction already disposed") // Note: Not a warning / error in mobx 4 either
        }
        startBatch();
        const notify = isSpyEnabled();
        let startTime;
        if (notify) {
            startTime = Date.now();
            spyReportStart({ name: this.name_, type: "reaction" });
        }
        this.isRunning = true;
        const prevReaction = globalState.trackingContext; // reactions could create reactions...
        globalState.trackingContext = this;
        const result = trackDerivedFunction(this, fn, undefined);
        globalState.trackingContext = prevReaction;
        this.isRunning = false;
        this.isTrackPending = false;
        if (this.isDisposed) {
            // disposed during last run. Clean up everything that was bound after the dispose call.
            clearObserving(this);
        }
        if (isCaughtException(result)) {
            this.reportExceptionInDerivation_(result.cause);
        }
        if (notify) {
            spyReportEnd({ time: Date.now() - startTime });
        }
        endBatch();
    }
    reportExceptionInDerivation_(error) {
        if (this.errorHandler_) {
            this.errorHandler_(error, this);
            return;
        }
        if (globalState.disableErrorBoundaries) {
            throw error;
        }
        const message = `[mobx] Encountered an uncaught exception that was thrown by a reaction or observer component, in: '${this}'`;
        if (!globalState.suppressReactionErrors) {
      console.error(message, error);
      /** If debugging brought you here, please, read the above message :-). Tnx! */
    } else {
      console.warn(`[mobx] (error in reaction '${this.name_}' suppressed, fix error of causing action below)`);
    } // prettier-ignore
        if (isSpyEnabled()) {
            spyReport({
                type: "error",
                name: this.name_,
                message,
                error: "" + error,
            });
        }
        globalState.globalReactionErrorHandlers.forEach(f => f(error, this));
    }
    dispose() {
        if (!this.isDisposed) {
            var _this$removeAbortList;
            this.isDisposed = true;
            // also covers self-disposal (`r.dispose()`, `when`), which bypasses the disposer
            (_this$removeAbortList = this.removeAbortListener_) == null
                || _this$removeAbortList.call(this);
            if (!this.isRunning) {
                // if disposed while running, clean up later. Maybe not optimal, but rare case
                startBatch();
                clearObserving(this);
                endBatch();
            }
        }
    }
    getDisposer_(abortSignal) {
        const dispose = () => this.dispose();
        // The first synchronous run can abort before this disposer is created.
        if (abortSignal != null && abortSignal.aborted) {
            this.dispose();
        } else if (
            abortSignal != null
            && abortSignal.addEventListener
            && !this.isDisposed
        ) {
            abortSignal.addEventListener("abort", dispose);
            this.removeAbortListener_ = () =>
                abortSignal.removeEventListener == null
                    ? void 0
                    : abortSignal.removeEventListener("abort", dispose);
        }
        dispose[$mobx] = this;
        if ("dispose" in Symbol && typeof Symbol.dispose === "symbol") {
            dispose[Symbol.dispose] = dispose;
        }
        return dispose;
    }
    toString() {
        return `Reaction[${this.name_}]`;
    }
}
function onReactionError(handler) {
    globalState.globalReactionErrorHandlers.push(handler);
    return () => {
        const idx = globalState.globalReactionErrorHandlers.indexOf(handler);
        if (idx >= 0) {
            globalState.globalReactionErrorHandlers.splice(idx, 1);
        }
    };
}
/**
 * Magic number alert!
 * Defines within how many times a reaction is allowed to re-trigger itself
 * until it is assumed that this is gonna be a never ending loop...
 */
const MAX_REACTION_ITERATIONS = 100;
let reactionScheduler = f => f();
function runReactions() {
    // Trampolining, if runReactions are already running, new reactions will be picked up
    if (globalState.inBatch > 0 || globalState.isRunningReactions) {
        return;
    }
    reactionScheduler(runReactionsHelper);
}
function runReactionsHelper() {
    globalState.isRunningReactions = true;
    const allReactions = globalState.pendingReactions;
    let iterations = 0;
    // While running reactions, new reactions might be triggered.
    // Hence we work with two variables and check whether
    // we converge to no remaining reactions after a while.
    while (allReactions.length > 0) {
        if (++iterations === MAX_REACTION_ITERATIONS) {
            console.error(
                `Reaction doesn't converge to a stable state after ${MAX_REACTION_ITERATIONS} iterations.`
                    + ` Probably there is a cycle in the reactive function: ${allReactions[0]}`,
            );
            allReactions.splice(0); // clear reactions
        }
        let remainingReactions = allReactions.splice(0);
        for (let i = 0, l = remainingReactions.length; i < l; i++) {
            remainingReactions[i].runReaction_();
        }
    }
    globalState.isRunningReactions = false;
}
const isReaction = /*#__PURE__*/ createInstanceofPredicate(
    "Reaction",
    Reaction,
);
function setReactionScheduler(fn) {
    const baseScheduler = reactionScheduler;
    reactionScheduler = f => fn(() => baseScheduler(f));
}

function isSpyEnabled() {
    return !!globalState.spyListeners.length;
}
function spyReport(event) {
    if (!globalState.spyListeners.length) {
        return;
    }
    const listeners = globalState.spyListeners;
    for (let i = 0, l = listeners.length; i < l; i++) {
        listeners[i](event);
    }
}
function spyReportStart(event) {
    const change = assign({}, event, { spyReportStart: true });
    spyReport(change);
}
const END_EVENT = { type: "report-end", spyReportEnd: true };
function spyReportEnd(change) {
    if (change) {
        spyReport(
            assign({}, change, { type: "report-end", spyReportEnd: true }),
        );
    } else {
        spyReport(END_EVENT);
    }
}
function spy(listener) {
    {
        globalState.spyListeners.push(listener);
        return once(() => {
            globalState.spyListeners = globalState.spyListeners.filter(
                l => l !== listener,
            );
        });
    }
}

const ACTION = "action";
const AUTOACTION = "autoAction";
const AUTOACTION_BOUND = "autoActionBound";
const DEFAULT_ACTION_NAME = "<unnamed action>";
const actionAnnotation = /*#__PURE__*/ createActionAnnotation(ACTION);
const autoActionAnnotation = /*#__PURE__*/ createActionAnnotation(AUTOACTION, {
    autoAction: true,
});
const autoActionBoundAnnotation = /*#__PURE__*/ createActionAnnotation(
    AUTOACTION_BOUND,
    { autoAction: true, bound: true },
);
function createActionDecoratorAnnotation(annotation) {
    return createDecoratorAnnotation(annotation, decorateAction20223_);
}
function createActionFactory(autoAction) {
    const res = function action(arg1, arg2) {
        if (arg2 && typeof arg2.kind === "string") {
            return decorateAction20223_(
                autoAction ? autoActionAnnotation : actionAnnotation,
                arg1,
                arg2,
            );
        }
        // action(fn() {})
        if (isFunction(arg1)) {
            return createAction(
                arg1.name || DEFAULT_ACTION_NAME,
                arg1,
                autoAction,
            );
        }
        // action("name", fn() {})
        if (isFunction(arg2)) {
            return createAction(arg1, arg2, autoAction);
        }
        // action("name") annotation
        if (isStringish(arg1)) {
            return createActionDecoratorAnnotation(
                createActionAnnotation(autoAction ? AUTOACTION : ACTION, {
                    name: arg1,
                    autoAction,
                }),
            );
        }
        {
            die("Invalid arguments for `action`");
        }
    };
    return res;
}
const action = /*#__PURE__*/ createActionFactory(false);
assign(action, actionAnnotation);
const autoAction = /*#__PURE__*/ createActionFactory(true);
assign(autoAction, autoActionAnnotation);
const autoActionBound = /*#__PURE__*/ createActionDecoratorAnnotation(
    autoActionBoundAnnotation,
);
function runInAction(fn) {
    return executeAction(
        fn.name || DEFAULT_ACTION_NAME,
        false,
        fn,
        this,
        undefined,
    );
}
function isAction(thing) {
    return isFunction(thing) && thing.isMobxAction === true;
}

/**
 * Creates a named reactive view and keeps it alive, so that the view is always
 * updated if one of the dependencies changes, even when the view is not further used by something else.
 * @param view The reactive view
 * @returns disposer function, which can be used to stop the view from being updated in the future.
 */
function autorun(view, opts = EMPTY_OBJECT) {
    var _opts$name, _opts$signal;
    {
        if (!isFunction(view)) {
            die("Autorun expects a function as first argument");
        }
        if (isAction(view)) {
            die(
                "Autorun does not accept actions since actions are untrackable",
            );
        }
    }
    const name =
        (_opts$name = opts == null ? void 0 : opts.name) != null
            ? _opts$name
            : view.name || "Autorun@" + getNextId();
    const runSync = !opts.scheduler && !opts.delay;
    let reaction;
    if (runSync) {
        // normal autorun
        reaction = new Reaction(
            name,
            function () {
                this.track(reactionRunner);
            },
            opts.onError,
            opts.requiresObservable,
        );
    } else {
        const scheduler = createSchedulerFromOptions(opts);
        // debounced autorun
        let isScheduled = false;
        reaction = new Reaction(
            name,
            () => {
                if (!isScheduled) {
                    isScheduled = true;
                    scheduler(() => {
                        isScheduled = false;
                        if (!reaction.isDisposed) {
                            reaction.track(reactionRunner);
                        }
                    });
                }
            },
            opts.onError,
            opts.requiresObservable,
        );
    }
    function reactionRunner() {
        view(reaction);
    }
    if (!(
        opts != null
        && (_opts$signal = opts.signal) != null
        && _opts$signal.aborted
    )) {
        reaction.schedule_();
    }
    return reaction.getDisposer_(opts == null ? void 0 : opts.signal);
}
const run$1 = f => f();
function createSchedulerFromOptions(opts) {
    return opts.scheduler
        ? opts.scheduler
        : opts.delay
          ? f => setTimeout(f, opts.delay)
          : run$1;
}
function reaction(expression, effect, opts = EMPTY_OBJECT) {
    var _opts$name2, _opts$signal2;
    {
        if (!isFunction(expression) || !isFunction(effect)) {
            die("First and second argument to reaction should be functions");
        }
        if (!isPlainObject(opts)) {
            die("Third argument of reactions should be an object");
        }
    }
    const name =
        (_opts$name2 = opts.name) != null
            ? _opts$name2
            : "Reaction@" + getNextId();
    const effectAction = action(
        name,
        opts.onError ? wrapErrorHandler(opts.onError, effect) : effect,
    );
    const runSync = !opts.scheduler && !opts.delay;
    const scheduler = createSchedulerFromOptions(opts);
    let firstTime = true;
    let isScheduled = false;
    let value;
    const equals = opts.equals || compareDefault;
    const r = new Reaction(
        name,
        () => {
            if (firstTime || runSync) {
                reactionRunner();
            } else if (!isScheduled) {
                isScheduled = true;
                scheduler(reactionRunner);
            }
        },
        opts.onError,
        opts.requiresObservable,
    );
    function reactionRunner() {
        isScheduled = false;
        if (r.isDisposed) {
            return;
        }
        let changed = false;
        const oldValue = value;
        r.track(() => {
            const nextValue = allowStateChanges(false, () => expression(r));
            changed = firstTime || !equals(value, nextValue);
            value = nextValue;
        });
        if (firstTime && opts.fireImmediately) {
            effectAction(value, oldValue, r);
        } else if (!firstTime && changed) {
            effectAction(value, oldValue, r);
        }
        firstTime = false;
    }
    if (!(
        opts != null
        && (_opts$signal2 = opts.signal) != null
        && _opts$signal2.aborted
    )) {
        r.schedule_();
    }
    return r.getDisposer_(opts == null ? void 0 : opts.signal);
}
function wrapErrorHandler(errorHandler, baseFn) {
    return function () {
        try {
            return baseFn.apply(this, arguments);
        } catch (e) {
            errorHandler.call(this, e);
        }
    };
}

const ALWAYS = "always";
const OBSERVED = "observed";
function configure(options) {
    {
        isolateGlobalState();
    }
    const { enforceActions } = options;
    if (enforceActions !== undefined) {
        const ea =
            enforceActions === ALWAYS ? ALWAYS : enforceActions === OBSERVED;
        globalState.enforceActions = ea;
        globalState.allowStateChanges =
            ea === true || ea === ALWAYS ? false : true;
    }
    [
        "computedRequiresReaction",
        "reactionRequiresObservable",
        "observableRequiresReaction",
        "disableErrorBoundaries",
        "safeDescriptors",
    ].forEach(key => {
        if (key in options) {
            globalState[key] = !!options[key];
        }
    });
    globalState.allowStateReads = !globalState.observableRequiresReaction;
    if (globalState.disableErrorBoundaries === true) {
        console.warn(
            "WARNING: Debug feature only. MobX will NOT recover from errors when `disableErrorBoundaries` is enabled.",
        );
    }
    if (options.reactionScheduler) {
        setReactionScheduler(options.reactionScheduler);
    }
}

function extendObservable(target, properties, annotations, options) {
    {
        if (arguments.length > 4) {
            die("'extendObservable' expected 2-4 arguments");
        }
        if (typeof target !== "object") {
            die("'extendObservable' expects an object as first argument");
        }
        if (isObservableMap(target)) {
            die(
                "'extendObservable' should not be used on maps, use map.merge instead",
            );
        }
        if (!isPlainObject(properties)) {
            die(
                `'extendObservable' only accepts plain objects as second argument`,
            );
        }
        if (isObservable(properties) || isObservable(annotations)) {
            die(
                `Extending an object with another observable (object) is not supported`,
            );
        }
    }
    // Pull descriptors first, so we don't have to deal with props added by administration ($mobx)
    const descriptors = getOwnPropertyDescriptors(properties);
    initObservable(() => {
        const adm = asObservableObject(target, options)[$mobx];
        ownKeys(descriptors).forEach(key => {
            adm.extend_(
                key,
                descriptors[key],
                // must pass "undefined" for { key: undefined }
                !annotations
                    ? true
                    : hasProp(annotations, key)
                      ? annotations[key]
                      : true,
            );
        });
    });
    return target;
}

let generatorId = 0;
class FlowCancellationError extends Error {
    constructor() {
        super("FLOW_CANCELLED");
        Object.setPrototypeOf(this, new.target.prototype);
        this.name = "FlowCancellationError";
    }
    toString() {
        return `Error: ${this.message}`;
    }
}
function createFlowDecoratorAnnotation(annotation) {
    return createDecoratorAnnotation(annotation, decorateFlow20223_);
}
const flowAnnotation = /*#__PURE__*/ createFlowAnnotation("flow");
const flowBoundAnnotation = /*#__PURE__*/ createFlowAnnotation("flowBound", {
    bound: true,
});
const flow = /*#__PURE__*/ assign(function flow(arg1, arg2) {
    if (arg2 && typeof arg2.kind === "string") {
        return decorateFlow20223_(flowAnnotation, arg1, arg2);
    }
    // flow(fn)
    if (arguments.length !== 1) {
        die(`Flow expects single argument with generator function`);
    }
    const generator = arg1;
    const name = generator.name || "<unnamed flow>";
    // Implementation based on https://github.com/tj/co/blob/master/index.js
    const res = function res() {
        const ctx = this;
        const args = arguments;
        const runId = ++generatorId;
        const gen = action(`${name} - runid: ${runId} - init`, generator).apply(
            ctx,
            args,
        );
        let rejector;
        let pendingPromise = undefined;
        const promise = new Promise(function (resolve, reject) {
            let stepId = 0;
            rejector = reject;
            function onFulfilled(res) {
                pendingPromise = undefined;
                let ret;
                try {
                    ret = action(
                        "development" !== "production"
                            ? `${name} - runid: ${runId} - yield ${stepId++}`
                            : name,
                        gen.next,
                    ).call(gen, res);
                } catch (e) {
                    return reject(e);
                }
                next(ret);
            }
            function onRejected(err) {
                pendingPromise = undefined;
                let ret;
                try {
                    ret = action(
                        "development" !== "production"
                            ? `${name} - runid: ${runId} - yield ${stepId++}`
                            : name,
                        gen.throw,
                    ).call(gen, err);
                } catch (e) {
                    return reject(e);
                }
                next(ret);
            }
            function next(ret) {
                if (isFunction(ret == null ? void 0 : ret.then)) {
                    // an async iterator
                    ret.then(next, reject);
                    return;
                }
                if (ret.done) {
                    return resolve(ret.value);
                }
                pendingPromise = Promise.resolve(ret.value);
                return pendingPromise.then(onFulfilled, onRejected);
            }
            onFulfilled(undefined); // kick off the process
        });
        const cancelActionName = `${name} - runid: ${runId} - cancel`;
        promise.cancel = action(cancelActionName, function () {
            try {
                if (pendingPromise) {
                    cancelPromise(pendingPromise);
                }
                // Finally block can return (or yield) stuff..
                const res = gen.return(undefined);
                // eat anything that promise would do, it's cancelled!
                const yieldedPromise = Promise.resolve(res.value);
                yieldedPromise.then(noop, noop);
                cancelPromise(yieldedPromise); // maybe it can be cancelled :)
                // reject our original promise
                rejector(new FlowCancellationError());
            } catch (e) {
                rejector(e); // there could be a throwing finally block
            }
        });
        return promise;
    };
    res.isMobXFlow = true;
    return res;
}, flowAnnotation);
const flowBound =
    /*#__PURE__*/ createFlowDecoratorAnnotation(flowBoundAnnotation);
function cancelPromise(promise) {
    if (isFunction(promise.cancel)) {
        promise.cancel();
    }
}
function isFlow(fn) {
    return (fn == null ? void 0 : fn.isMobXFlow) === true;
}

function intercept(thing, propOrHandler, handler) {
    if (isFunction(handler)) {
        return interceptProperty(thing, propOrHandler, handler);
    } else {
        return interceptInterceptable(thing, propOrHandler);
    }
}
function interceptInterceptable(thing, handler) {
    return registerInterceptor(getAdministration(thing), handler);
}
function interceptProperty(thing, property, handler) {
    return registerInterceptor(getAdministration(thing, property), handler);
}

function _isObservable(value, property) {
    if (!value) {
        return false;
    }
    // For first check, see #701
    return (
        isObservableObject(value)
        || !!value[$mobx]
        || isAtom(value)
        || isReaction(value)
        || isComputedValue(value)
    );
}
function isObservable(value) {
    if (arguments.length !== 1) {
        die(
            `isObservable expects only 1 argument. Use isObservableProp to inspect the observability of a property`,
        );
    }
    return _isObservable(value);
}

/**
 * During a transaction no views are updated until the end of the transaction.
 * The transaction will be run synchronously nonetheless.
 *
 * @param action a function that updates some reactive state
 * @returns any value that was returned by the 'action' parameter.
 */
function transaction(action, thisArg = undefined) {
    startBatch();
    try {
        return action.apply(thisArg);
    } finally {
        endBatch();
    }
}

function getAdm(target) {
    return target[$mobx];
}
// Optimization: we don't need the intermediate objects and could have a completely custom administration for DynamicObjects,
// and skip either the internal values map, or the base object with its property descriptors!
const objectProxyTraps = {
    has(target, name) {
        return getAdm(target).has_(name);
    },
    get(target, name) {
        return getAdm(target).get_(name);
    },
    set(target, name, value) {
        var _getAdm$set_;
        if (!isStringish(name)) {
            return false;
        }
        // null (intercepted) -> true (success)
        return (_getAdm$set_ = getAdm(target).set_(name, value, true)) != null
            ? _getAdm$set_
            : true;
    },
    deleteProperty(target, name) {
        var _getAdm$delete_;
        if (!isStringish(name)) {
            return false;
        }
        // null (intercepted) -> true (success)
        return (_getAdm$delete_ = getAdm(target).delete_(name, true)) != null
            ? _getAdm$delete_
            : true;
    },
    defineProperty(target, name, descriptor) {
        var _getAdm$definePropert;
        // null (intercepted) -> true (success)
        return (_getAdm$definePropert = getAdm(target).defineProperty_(
            name,
            descriptor,
        )) != null
            ? _getAdm$definePropert
            : true;
    },
    ownKeys(target) {
        return getAdm(target).ownKeys_();
    },
    preventExtensions(target) {
        die(13);
    },
};
function asDynamicObservableObject(target, options) {
    var _target$$mobx, _target$$mobx$proxy_;
    target = asObservableObject(target, options);
    return (_target$$mobx$proxy_ = (_target$$mobx = target[$mobx]).proxy_)
        != null
        ? _target$$mobx$proxy_
        : (_target$$mobx.proxy_ = new Proxy(target, objectProxyTraps));
}

function hasInterceptors(interceptable) {
    return (
        interceptable.interceptors_ !== undefined
        && interceptable.interceptors_.length > 0
    );
}
function registerInterceptor(interceptable, handler) {
    let interceptors = interceptable.interceptors_;
    if (interceptors) {
        interceptors.push(handler);
    } else {
        // Allocate at the exact size: pushing onto an empty array over-allocates its backing store
        interceptors = interceptable.interceptors_ = [handler];
    }
    return once(() => {
        const idx = interceptors.indexOf(handler);
        if (idx !== -1) {
            interceptors.splice(idx, 1);
        }
    });
}
function interceptChange(interceptable, change) {
    const prevU = untrackedStart();
    try {
        // Interceptor can modify the array, copy it to avoid concurrent modification, see #1950
        const interceptors = [...(interceptable.interceptors_ || [])];
        for (let i = 0, l = interceptors.length; i < l; i++) {
            change = interceptors[i](change);
            if (change && !change.type) {
                die(14);
            }
            if (!change) {
                break;
            }
        }
        return change;
    } finally {
        untrackedEnd(prevU);
    }
}

function hasListeners(listenable) {
    return (
        listenable.changeListeners_ !== undefined
        && listenable.changeListeners_.length > 0
    );
}
function notifyListeners(listenable, change) {
    const prevU = untrackedStart();
    let listeners = listenable.changeListeners_;
    if (!listeners) {
        return;
    }
    listeners = listeners.slice();
    for (let i = 0, l = listeners.length; i < l; i++) {
        listeners[i](change);
    }
    untrackedEnd(prevU);
}
// proto[keysSymbol] = new Set<PropertyKey>()
const keysSymbol = /*#__PURE__*/ Symbol("mobx-keys");
function makeAutoObservable(target, overrides, options) {
    {
        if (!isPlainObject(target) && !isPlainObject(getPrototypeOf(target))) {
            die(
                `'makeAutoObservable' can only be used for classes that don't have a superclass`,
            );
        }
        if (isObservableObject(target)) {
            die(
                `makeAutoObservable can only be used on objects not already made observable`,
            );
        }
    }
    // Optimization: avoid visiting protos
    // Assumes that annotation.make_/.extend_ works the same for plain objects
    if (isPlainObject(target)) {
        return extendObservable(target, target, overrides, options);
    }
    initObservable(() => {
        const adm = asObservableObject(target, options)[$mobx];
        // Optimization: cache keys on proto
        // Assumes makeAutoObservable can be called only once per object and can't be used in subclass
        if (!target[keysSymbol]) {
            const proto = getPrototypeOf(target);
            const keys = new Set([...ownKeys(target), ...ownKeys(proto)]);
            keys.delete("constructor");
            keys.delete($mobx);
            addHiddenProp(proto, keysSymbol, keys);
        }
        target[keysSymbol].forEach(key =>
            make_(
                adm,
                key,
                // must pass "undefined" for { key: undefined }
                !overrides
                    ? true
                    : hasProp(overrides, key)
                      ? overrides[key]
                      : true,
            ),
        );
    });
    return target;
}
function make_(adm, key, annotation) {
    if (annotation === true) {
        annotation = adm.defaultAnnotation_;
    }
    if (annotation === false) {
        return;
    }
    assertAnnotable(adm, annotation, key);
    if (!(key in adm.target_)) {
        die(1, annotation.annotationType_, `${adm.name_}.${key.toString()}`);
    }
    let source = adm.target_;
    while (source && source !== objectPrototype) {
        const descriptor = getDescriptor(source, key);
        if (descriptor) {
            const outcome = annotation.make_(adm, key, descriptor, source);
            if (outcome === 0 /* MakeResult.Cancel */) {
                return;
            }
            if (outcome === 1 /* MakeResult.Break */) {
                break;
            }
        }
        source = getPrototypeOf(source);
    }
    recordAnnotationApplied(adm, annotation, key);
}

const SPLICE = "splice";
const UPDATE = "update";
const MAX_SPLICE_SIZE = 10000; // See e.g. https://github.com/mobxjs/mobx/issues/859
const arrayTraps = {
    get(target, name) {
        const adm = target[$mobx];
        if (name === $mobx) {
            return adm;
        }
        if (name === "length") {
            return adm.getArrayLength_();
        }
        if (typeof name === "string" && !isNaN(name)) {
            return adm.get_(parseInt(name));
        }
        if (hasProp(arrayExtensions, name)) {
            return arrayExtensions[name];
        }
        return target[name];
    },
    set(target, name, value) {
        const adm = target[$mobx];
        if (name === "length") {
            adm.setArrayLength_(value);
        } else if (typeof name === "symbol" || isNaN(name)) {
            target[name] = value;
        } else {
            // numeric string
            adm.set_(parseInt(name), value);
        }
        return true;
    },
    preventExtensions() {
        die(15);
    },
};
class ObservableArrayAdministration {
    constructor(name = "ObservableArray@" + getNextId(), enhancer, owned_) {
        this.owned_ = void 0;
        this.atom_ = void 0;
        this.values_ = [];
        // this is the prop that gets proxied, so can't replace it!
        this.interceptors_ = void 0;
        this.changeListeners_ = void 0;
        this.enhancer_ = void 0;
        this.dehancer = void 0;
        this.proxy_ = void 0;
        this.lastKnownLength_ = 0;
        this.owned_ = owned_;
        this.atom_ = new Atom(name);
        this.enhancer_ = (newV, oldV) => enhancer(newV, oldV, name + "[..]");
    }
    dehanceValue_(value) {
        if (this.dehancer !== undefined) {
            return this.dehancer(value);
        }
        return value;
    }
    dehanceValues_(values) {
        if (this.dehancer !== undefined && values.length > 0) {
            return values.map(this.dehancer);
        }
        return values;
    }
    getArrayLength_() {
        this.atom_.reportObserved();
        return this.values_.length;
    }
    setArrayLength_(newLength) {
        if (!Number.isInteger(newLength) || newLength < 0) {
            die(40, newLength);
        }
        let currentLength = this.values_.length;
        if (newLength === currentLength) {
            return;
        } else if (newLength > currentLength) {
            const newItems = arrayFrom({ length: newLength - currentLength });
            this.spliceWithArray_(currentLength, 0, newItems);
        } else {
            this.spliceWithArray_(newLength, currentLength - newLength);
        }
    }
    updateArrayLength_(oldLength, delta) {
        if (oldLength !== this.lastKnownLength_) {
            die(16);
        }
        this.lastKnownLength_ += delta;
    }
    spliceWithArray_(index, deleteCount, newItems) {
        checkIfStateModificationsAreAllowed(this.atom_);
        const length = this.values_.length;
        if (index === undefined) {
            index = 0;
        } else if (index > length) {
            index = length;
        } else if (index < 0) {
            index = Math.max(0, length + index);
        }
        if (arguments.length === 1) {
            deleteCount = length - index;
        } else if (deleteCount === undefined || deleteCount === null) {
            deleteCount = 0;
        } else {
            deleteCount = Math.max(0, Math.min(deleteCount, length - index));
        }
        if (newItems === undefined) {
            newItems = EMPTY_ARRAY;
        }
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                object: this.proxy_,
                type: SPLICE,
                index,
                removedCount: deleteCount,
                added: newItems,
            });
            if (!change) {
                return EMPTY_ARRAY;
            }
            deleteCount = change.removedCount;
            newItems = change.added;
        }
        newItems =
            newItems.length === 0
                ? newItems
                : newItems.map(v => this.enhancer_(v, undefined));
        {
            const lengthDelta = newItems.length - deleteCount;
            this.updateArrayLength_(length, lengthDelta); // checks if internal array wasn't modified
        }
        const res = this.spliceItemsIntoValues_(index, deleteCount, newItems);
        if (deleteCount !== 0 || newItems.length !== 0) {
            this.notifyArraySplice_(index, newItems, res);
        }
        return this.dehanceValues_(res);
    }
    spliceItemsIntoValues_(index, deleteCount, newItems) {
        if (newItems.length < MAX_SPLICE_SIZE) {
            return this.values_.splice(index, deleteCount, ...newItems);
        } else {
            // The items removed by the splice
            const res = this.values_.slice(index, index + deleteCount);
            // The items that that should remain at the end of the array
            let oldItems = this.values_.slice(index + deleteCount);
            // New length is the previous length + addition count - deletion count
            this.values_.length += newItems.length - deleteCount;
            for (let i = 0; i < newItems.length; i++) {
                this.values_[index + i] = newItems[i];
            }
            for (let i = 0; i < oldItems.length; i++) {
                this.values_[index + newItems.length + i] = oldItems[i];
            }
            return res;
        }
    }
    notifyArrayChildUpdate_(index, newValue, oldValue) {
        const notifySpy = !this.owned_ && isSpyEnabled();
        const notify = hasListeners(this);
        const change =
            notify || notifySpy
                ? {
                      observableKind: "array",
                      object: this.proxy_,
                      type: UPDATE,
                      debugObjectName: this.atom_.name_,
                      index,
                      newValue,
                      oldValue,
                  }
                : null;
        // The reason why this is on right hand side here (and not above), is this way the uglifier will drop it, but it won't
        // cause any runtime overhead in development mode without NODE_ENV set, unless spying is enabled
        if (notifySpy) {
            spyReportStart(change);
        }
        this.atom_.reportChanged();
        if (notify) {
            notifyListeners(this, change);
        }
        if (notifySpy) {
            spyReportEnd();
        }
    }
    notifyArraySplice_(index, added, removed) {
        const notifySpy = !this.owned_ && isSpyEnabled();
        const notify = hasListeners(this);
        const change =
            notify || notifySpy
                ? {
                      observableKind: "array",
                      object: this.proxy_,
                      debugObjectName: this.atom_.name_,
                      type: SPLICE,
                      index,
                      removed,
                      added,
                      removedCount: removed.length,
                      addedCount: added.length,
                  }
                : null;
        if (notifySpy) {
            spyReportStart(change);
        }
        this.atom_.reportChanged();
        // conform: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/observe
        if (notify) {
            notifyListeners(this, change);
        }
        if (notifySpy) {
            spyReportEnd();
        }
    }
    get_(index) {
        this.atom_.reportObserved();
        return this.dehanceValue_(this.values_[index]);
    }
    set_(index, newValue) {
        const values = this.values_;
        if (index < values.length) {
            // update at index in range
            checkIfStateModificationsAreAllowed(this.atom_);
            const oldValue = values[index];
            if (hasInterceptors(this)) {
                const change = interceptChange(this, {
                    type: UPDATE,
                    object: this.proxy_,
                    // since "this" is the real array we need to pass its proxy
                    index,
                    newValue,
                });
                if (!change) {
                    return;
                }
                newValue = change.newValue;
            }
            newValue = this.enhancer_(newValue, oldValue);
            const changed = newValue !== oldValue;
            if (changed) {
                values[index] = newValue;
                this.notifyArrayChildUpdate_(index, newValue, oldValue);
            }
        } else {
            // For out of bound index, we don't create an actual sparse array,
            // but rather fill the holes with undefined (same as setArrayLength_).
            // This could be considered a bug.
            const newItems = arrayFrom({ length: index + 1 - values.length });
            newItems[newItems.length - 1] = newValue;
            this.spliceWithArray_(values.length, 0, newItems);
        }
    }
}
function createObservableArray(
    initialValues,
    enhancer,
    name = "ObservableArray@" + getNextId(),
    owned = false,
) {
    return initObservable(() => {
        const adm = new ObservableArrayAdministration(name, enhancer, owned);
        addHiddenFinalProp(adm.values_, $mobx, adm);
        const proxy = new Proxy(adm.values_, arrayTraps);
        adm.proxy_ = proxy;
        if (initialValues && initialValues.length) {
            adm.spliceWithArray_(0, 0, initialValues);
        }
        return proxy;
    });
}
// eslint-disable-next-line
var arrayExtensions = {
    clear() {
        return this.splice(0);
    },
    replace(newItems) {
        const adm = this[$mobx];
        return adm.spliceWithArray_(0, adm.values_.length, newItems);
    },
    // Used by JSON.stringify
    toJSON() {
        return this.slice();
    },
    /*
     * functions that do alter the internal structure of the array, (based on lib.es6.d.ts)
     * since these functions alter the inner structure of the array, the have side effects.
     * Because the have side effects, they should not be used in computed function,
     * and for that reason the do not call dependencyState.notifyObserved
     */
    splice(index, deleteCount, ...newItems) {
        const adm = this[$mobx];
        switch (arguments.length) {
            case 0:
                return [];
            case 1:
                return adm.spliceWithArray_(index);
            case 2:
                return adm.spliceWithArray_(index, deleteCount);
        }
        return adm.spliceWithArray_(index, deleteCount, newItems);
    },
    spliceWithArray(index, deleteCount, newItems) {
        return this[$mobx].spliceWithArray_(index, deleteCount, newItems);
    },
    push(...items) {
        const adm = this[$mobx];
        adm.spliceWithArray_(adm.values_.length, 0, items);
        return adm.values_.length;
    },
    pop() {
        return this.splice(Math.max(this[$mobx].values_.length - 1, 0), 1)[0];
    },
    shift() {
        return this.splice(0, 1)[0];
    },
    unshift(...items) {
        const adm = this[$mobx];
        adm.spliceWithArray_(0, 0, items);
        return adm.values_.length;
    },
    reverse() {
        // reverse by default mutates in place before returning the result
        // which makes it both a 'derivation' and a 'mutation'.
        if (globalState.trackingDerivation) {
            die(37, "reverse");
        }
        this.replace(this.slice().reverse());
        return this;
    },
    sort() {
        // sort by default mutates in place before returning the result
        // which goes against all good practices. Let's not change the array in place!
        if (globalState.trackingDerivation) {
            die(37, "sort");
        }
        const copy = this.slice();
        copy.sort.apply(copy, arguments);
        this.replace(copy);
        return this;
    },
    remove(value) {
        const adm = this[$mobx];
        const idx = adm.dehanceValues_(adm.values_).indexOf(value);
        if (idx > -1) {
            this.splice(idx, 1);
            return true;
        }
        return false;
    },
};
/**
 * Wrap function from prototype
 * Without this, everything works as well, but this works
 * faster as everything works on unproxied values
 */
addArrayExtension("at", simpleFunc);
addArrayExtension("concat", simpleFunc);
addArrayExtension("flat", simpleFunc);
addArrayExtension("includes", simpleFunc);
addArrayExtension("indexOf", simpleFunc);
addArrayExtension("join", simpleFunc);
addArrayExtension("lastIndexOf", simpleFunc);
addArrayExtension("slice", simpleFunc);
addArrayExtension("toString", simpleFunc);
addArrayExtension("toLocaleString", simpleFunc);
addArrayExtension("toSorted", simpleFunc);
addArrayExtension("toSpliced", simpleFunc);
addArrayExtension("with", simpleFunc);
// map
addArrayExtension("every", mapLikeFunc);
addArrayExtension("filter", mapLikeFunc);
addArrayExtension("find", mapLikeFunc);
addArrayExtension("findIndex", mapLikeFunc);
addArrayExtension("findLast", mapLikeFunc);
addArrayExtension("findLastIndex", mapLikeFunc);
addArrayExtension("flatMap", mapLikeFunc);
addArrayExtension("forEach", mapLikeFunc);
addArrayExtension("map", mapLikeFunc);
addArrayExtension("some", mapLikeFunc);
addArrayExtension("toReversed", mapLikeFunc);
// reduce
addArrayExtension("reduce", reduceLikeFunc);
addArrayExtension("reduceRight", reduceLikeFunc);
function addArrayExtension(funcName, funcFactory) {
    if (typeof Array.prototype[funcName] === "function") {
        arrayExtensions[funcName] = funcFactory(funcName);
    }
}
// Report and delegate to dehanced array
function simpleFunc(funcName) {
    return function () {
        const adm = this[$mobx];
        adm.atom_.reportObserved();
        const dehancedValues = adm.dehanceValues_(adm.values_);
        return dehancedValues[funcName].apply(dehancedValues, arguments);
    };
}
// Make sure callbacks receive correct array arg #2326
function mapLikeFunc(funcName) {
    return function (callback, thisArg) {
        const adm = this[$mobx];
        adm.atom_.reportObserved();
        const dehancedValues = adm.dehanceValues_(adm.values_);
        return dehancedValues[funcName]((element, index) => {
            return callback.call(thisArg, element, index, this);
        });
    };
}
// Make sure callbacks receive correct array arg #2326
function reduceLikeFunc(funcName) {
    return function () {
        const adm = this[$mobx];
        adm.atom_.reportObserved();
        const dehancedValues = adm.dehanceValues_(adm.values_);
        // #2432 - reduce behavior depends on arguments.length
        const callback = arguments[0];
        arguments[0] = (accumulator, currentValue, index) => {
            return callback(accumulator, currentValue, index, this);
        };
        return dehancedValues[funcName].apply(dehancedValues, arguments);
    };
}
const isObservableArrayAdministration = /*#__PURE__*/ createInstanceofPredicate(
    "ObservableArrayAdministration",
    ObservableArrayAdministration,
);
function isObservableArray(thing) {
    return isObject(thing) && isObservableArrayAdministration(thing[$mobx]);
}

const ObservableMapMarker = {};
const ADD = "add";
const DELETE = "delete";
// just extend Map? See also https://gist.github.com/nestharus/13b4d74f2ef4a2f4357dbd3fc23c1e54
// But: https://github.com/mobxjs/mobx/issues/1556
class ObservableMap {
    constructor(
        initialData,
        enhancer_ = deepEnhancer,
        name_ = "ObservableMap@" + getNextId(),
    ) {
        this.enhancer_ = void 0;
        this.name_ = void 0;
        this[$mobx] = ObservableMapMarker;
        this.data_ = void 0;
        this.hasMap_ = void 0;
        // hasMap, not hashMap >-).
        this.keysAtom_ = void 0;
        this.interceptors_ = void 0;
        this.changeListeners_ = void 0;
        this.dehancer = void 0;
        this.enhancer_ = enhancer_;
        this.name_ = name_;
        initObservable(() => {
            this.keysAtom_ = createAtom(
                "development" !== "production"
                    ? `${this.name_}.keys()`
                    : "ObservableMap.keys()",
            );
            this.data_ = new Map();
            this.hasMap_ = new Map();
            if (initialData) {
                this.merge(initialData);
            }
        });
    }
    has_(key) {
        return this.data_.has(key);
    }
    has(key) {
        if (!globalState.trackingDerivation) {
            return this.has_(key);
        }
        let entry = this.hasMap_.get(key);
        if (!entry) {
            const newEntry = (entry = new ObservableValue(
                this.has_(key),
                referenceEnhancer,
                `${this.name_}.${stringifyKey(key)}?`,
                false,
            ));
            this.hasMap_.set(key, newEntry);
            newEntry.onBUOL = new Set([() => this.hasMap_.delete(key)]);
        }
        return entry.get();
    }
    set(key, value) {
        const hasKey = this.has_(key);
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                type: hasKey ? UPDATE : ADD,
                object: this,
                newValue: value,
                name: key,
            });
            if (!change) {
                return this;
            }
            value = change.newValue;
        }
        if (hasKey) {
            this.updateValue_(key, value);
        } else {
            this.addValue_(key, value);
        }
        return this;
    }
    delete(key) {
        checkIfStateModificationsAreAllowed(this.keysAtom_);
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                type: DELETE,
                object: this,
                name: key,
            });
            if (!change) {
                return false;
            }
        }
        if (this.has_(key)) {
            const notifySpy = isSpyEnabled();
            const notify = hasListeners(this);
            const change =
                notify || notifySpy
                    ? {
                          observableKind: "map",
                          debugObjectName: this.name_,
                          type: DELETE,
                          object: this,
                          oldValue: this.data_.get(key).value_,
                          name: key,
                      }
                    : null;
            if (notifySpy) {
                spyReportStart(change);
            } // TODO fix type
            transaction(() => {
                var _this$hasMap_$get;
                this.keysAtom_.reportChanged();
                (_this$hasMap_$get = this.hasMap_.get(key)) == null
                    || _this$hasMap_$get.set(false);
                const observable = this.data_.get(key);
                observable.setNewValue_(undefined);
                this.data_.delete(key);
            });
            if (notify) {
                notifyListeners(this, change);
            }
            if (notifySpy) {
                spyReportEnd();
            }
            return true;
        }
        return false;
    }
    updateValue_(key, newValue) {
        const observable = this.data_.get(key);
        newValue = observable.prepareNewValue_(newValue);
        if (newValue !== globalState.UNCHANGED) {
            const notifySpy = isSpyEnabled();
            const notify = hasListeners(this);
            const change =
                notify || notifySpy
                    ? {
                          observableKind: "map",
                          debugObjectName: this.name_,
                          type: UPDATE,
                          object: this,
                          oldValue: observable.value_,
                          name: key,
                          newValue,
                      }
                    : null;
            if (notifySpy) {
                spyReportStart(change);
            } // TODO fix type
            observable.setNewValue_(newValue);
            if (notify) {
                notifyListeners(this, change);
            }
            if (notifySpy) {
                spyReportEnd();
            }
        }
    }
    addValue_(key, newValue) {
        checkIfStateModificationsAreAllowed(this.keysAtom_);
        transaction(() => {
            var _this$hasMap_$get2;
            const observable = new ObservableValue(
                newValue,
                this.enhancer_,
                `${this.name_}.${stringifyKey(key)}`,
                false,
            );
            this.data_.set(key, observable);
            newValue = observable.value_; // value might have been changed
            (_this$hasMap_$get2 = this.hasMap_.get(key)) == null
                || _this$hasMap_$get2.set(true);
            this.keysAtom_.reportChanged();
        });
        const notifySpy = isSpyEnabled();
        const notify = hasListeners(this);
        const change =
            notify || notifySpy
                ? {
                      observableKind: "map",
                      debugObjectName: this.name_,
                      type: ADD,
                      object: this,
                      name: key,
                      newValue,
                  }
                : null;
        if (notifySpy) {
            spyReportStart(change);
        } // TODO fix type
        if (notify) {
            notifyListeners(this, change);
        }
        if (notifySpy) {
            spyReportEnd();
        }
    }
    get(key) {
        if (this.has(key)) {
            return this.dehanceValue_(this.data_.get(key).get());
        }
        return this.dehanceValue_(undefined);
    }
    getOrInsert(key, value) {
        if (!this.has(key)) {
            this.set(key, value);
        }
        return this.get(key);
    }
    getOrInsertComputed(key, callback) {
        if (!this.has(key)) {
            this.set(key, callback(key));
        }
        return this.get(key);
    }
    dehanceValue_(value) {
        if (this.dehancer !== undefined) {
            return this.dehancer(value);
        }
        return value;
    }
    keys() {
        this.keysAtom_.reportObserved();
        return this.data_.keys();
    }
    values() {
        const self = this;
        const keys = this.keys();
        return makeIterableForMap({
            next() {
                const { done, value } = keys.next();
                return { done, value: done ? undefined : self.get(value) };
            },
        });
    }
    entries() {
        const self = this;
        const keys = this.keys();
        return makeIterableForMap({
            next() {
                const { done, value } = keys.next();
                return {
                    done,
                    value: done ? undefined : [value, self.get(value)],
                };
            },
        });
    }
    [Symbol.iterator]() {
        return this.entries();
    }
    forEach(callback, thisArg) {
        for (const [key, value] of this) {
            callback.call(thisArg, value, key, this);
        }
    }
    /** Merge another object into this object, returns this. */
    merge(other) {
        if (isObservableMap(other)) {
            other = new Map(other);
        }
        transaction(() => {
            if (isPlainObject(other)) {
                getPlainObjectKeys(other).forEach(key =>
                    this.set(key, other[key]),
                );
            } else if (isArray(other)) {
                other.forEach(([key, value]) => this.set(key, value));
            } else if (isES6Map(other)) {
                if (!isPlainES6Map(other)) {
                    die(19, other);
                }
                other.forEach((value, key) => this.set(key, value));
            } else if (other !== null && other !== undefined) {
                die(20, other);
            }
        });
        return this;
    }
    clear() {
        transaction(() => {
            untracked(() => {
                for (const key of this.keys()) {
                    this.delete(key);
                }
            });
        });
    }
    replace(values) {
        // Implementation requirements:
        // - respect ordering of replacement map
        // - allow interceptors to run and potentially prevent individual operations
        // - don't recreate observables that already exist in original map (so we don't destroy existing subscriptions)
        // - don't _keysAtom.reportChanged if the keys of resulting map are indentical (order matters!)
        // - note that result map may differ from replacement map due to the interceptors
        transaction(() => {
            // Convert to map so we can do quick key lookups
            const replacementMap = convertToMap(values);
            const orderedData = new Map();
            // Used for optimization
            let keysReportChangedCalled = false;
            // Delete keys that don't exist in replacement map
            // if the key deletion is prevented by interceptor
            // add entry at the beginning of the result map
            for (const key of this.data_.keys()) {
                // Concurrently iterating/deleting keys
                // iterator should handle this correctly
                if (!replacementMap.has(key)) {
                    const deleted = this.delete(key);
                    // Was the key removed?
                    if (deleted) {
                        // _keysAtom.reportChanged() was already called
                        keysReportChangedCalled = true;
                    } else {
                        // Delete prevented by interceptor
                        const value = this.data_.get(key);
                        orderedData.set(key, value);
                    }
                }
            }
            // Merge entries
            for (const [key, value] of replacementMap.entries()) {
                // We will want to know whether a new key is added
                const keyExisted = this.data_.has(key);
                // Add or update value
                this.set(key, value);
                // The addition could have been prevent by interceptor
                if (this.data_.has(key)) {
                    // The update could have been prevented by interceptor
                    // and also we want to preserve existing values
                    // so use value from _data map (instead of replacement map)
                    const _value = this.data_.get(key);
                    orderedData.set(key, _value);
                    // Was a new key added?
                    if (!keyExisted) {
                        // _keysAtom.reportChanged() was already called
                        keysReportChangedCalled = true;
                    }
                }
            }
            // Check for possible key order change
            if (!keysReportChangedCalled) {
                if (this.data_.size !== orderedData.size) {
                    // If size differs, keys are definitely modified
                    this.keysAtom_.reportChanged();
                } else {
                    const iter1 = this.data_.keys();
                    const iter2 = orderedData.keys();
                    let next1 = iter1.next();
                    let next2 = iter2.next();
                    while (!next1.done) {
                        if (next1.value !== next2.value) {
                            this.keysAtom_.reportChanged();
                            break;
                        }
                        next1 = iter1.next();
                        next2 = iter2.next();
                    }
                }
            }
            // Use correctly ordered map
            this.data_ = orderedData;
        });
        return this;
    }
    get size() {
        this.keysAtom_.reportObserved();
        return this.data_.size;
    }
    toString() {
        return "[object ObservableMap]";
    }
    toJSON() {
        return arrayFrom(this);
    }
    get [Symbol.toStringTag]() {
        return "Map";
    }
}
// eslint-disable-next-line
var isObservableMap = /*#__PURE__*/ createInstanceofPredicate(
    "ObservableMap",
    ObservableMap,
);
function makeIterableForMap(iterator) {
    iterator[Symbol.toStringTag] = "MapIterator";
    return makeIterable(iterator);
}
function convertToMap(dataStructure) {
    if (isES6Map(dataStructure) || isObservableMap(dataStructure)) {
        return dataStructure;
    } else if (isArray(dataStructure)) {
        return new Map(dataStructure);
    } else if (isPlainObject(dataStructure)) {
        const map = new Map();
        for (const key in dataStructure) {
            map.set(key, dataStructure[key]);
        }
        return map;
    } else {
        return die(21, dataStructure);
    }
}

const ObservableSetMarker = {};
class ObservableSet {
    constructor(
        initialData,
        enhancer = deepEnhancer,
        name_ = "ObservableSet@" + getNextId(),
    ) {
        this.name_ = void 0;
        this[$mobx] = ObservableSetMarker;
        this.data_ = new Set();
        this.atom_ = void 0;
        this.changeListeners_ = void 0;
        this.interceptors_ = void 0;
        this.dehancer = void 0;
        this.enhancer_ = void 0;
        this.name_ = name_;
        this.enhancer_ = (newV, oldV) => enhancer(newV, oldV, name_);
        initObservable(() => {
            this.atom_ = createAtom(this.name_);
            if (initialData) {
                this.replace(initialData);
            }
        });
    }
    dehanceValue_(value) {
        if (this.dehancer !== undefined) {
            return this.dehancer(value);
        }
        return value;
    }
    clear() {
        transaction(() => {
            untracked(() => {
                for (const value of this.data_.values()) {
                    this.delete(value);
                }
            });
        });
    }
    forEach(callbackFn, thisArg) {
        for (const value of this) {
            callbackFn.call(thisArg, value, value, this);
        }
    }
    get size() {
        this.atom_.reportObserved();
        return this.data_.size;
    }
    add(value) {
        checkIfStateModificationsAreAllowed(this.atom_);
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                type: ADD,
                object: this,
                newValue: value,
            });
            if (!change) {
                return this;
            }
            // implemented reassignment same as it's done for ObservableMap
            value = change.newValue;
        }
        if (!this.has_(value)) {
            transaction(() => {
                value = this.enhancer_(value, undefined); // report the stored value, like map and array
                this.data_.add(value);
                this.atom_.reportChanged();
            });
            const notifySpy = isSpyEnabled();
            const notify = hasListeners(this);
            const change =
                notify || notifySpy
                    ? {
                          observableKind: "set",
                          debugObjectName: this.name_,
                          type: ADD,
                          object: this,
                          newValue: value,
                      }
                    : null;
            if (notifySpy && "development" !== "production") {
                spyReportStart(change);
            }
            if (notify) {
                notifyListeners(this, change);
            }
            if (notifySpy && "development" !== "production") {
                spyReportEnd();
            }
        }
        return this;
    }
    delete(value) {
        checkIfStateModificationsAreAllowed(this.atom_);
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                type: DELETE,
                object: this,
                oldValue: value,
            });
            if (!change) {
                return false;
            }
        }
        if (this.has_(value)) {
            const notifySpy = isSpyEnabled();
            const notify = hasListeners(this);
            const change =
                notify || notifySpy
                    ? {
                          observableKind: "set",
                          debugObjectName: this.name_,
                          type: DELETE,
                          object: this,
                          oldValue: value,
                      }
                    : null;
            if (notifySpy && "development" !== "production") {
                spyReportStart(change);
            }
            transaction(() => {
                this.atom_.reportChanged();
                this.data_.delete(value);
            });
            if (notify) {
                notifyListeners(this, change);
            }
            if (notifySpy && "development" !== "production") {
                spyReportEnd();
            }
            return true;
        }
        return false;
    }
    has_(value) {
        return this.data_.has(this.dehanceValue_(value));
    }
    has(value) {
        this.atom_.reportObserved();
        return this.has_(value);
    }
    entries() {
        const values = this.values();
        return makeIterableForSet({
            next() {
                const { value, done } = values.next();
                return !done
                    ? { value: [value, value], done }
                    : { value: undefined, done };
            },
        });
    }
    keys() {
        return this.values();
    }
    values() {
        this.atom_.reportObserved();
        const self = this;
        const values = this.data_.values();
        return makeIterableForSet({
            next() {
                const { value, done } = values.next();
                return !done
                    ? { value: self.dehanceValue_(value), done }
                    : { value: undefined, done };
            },
        });
    }
    replace(other) {
        if (isObservableSet(other)) {
            other = new Set(other);
        }
        if (isArray(other) || isES6Set(other)) {
            // Only emit `delete`/`add` events (and `reportChanged`) for values that
            // actually change, instead of clearing and re-adding everything. `add` and
            // `delete` are already no-ops for values that are respectively already
            // present or already absent, so we just need to avoid deleting values that
            // are part of the replacement. See #3761.
            transaction(() => {
                // Collect the desired values for quick lookup. `other` is already a Set
                // here when it was passed (or snapshotted from an observable set) as one,
                // so reuse it rather than allocating another; arrays are wrapped (which
                // also dedupes them).
                const replacementValues = isES6Set(other)
                    ? other
                    : new Set(other);
                // Short-circuit the trivial cases: an empty replacement is just a clear,
                // and replacing into an empty set only needs the adds.
                if (replacementValues.size === 0) {
                    this.clear();
                    return;
                }
                if (this.data_.size === 0) {
                    replacementValues.forEach(value => this.add(value));
                    return;
                }
                // Delete values that are not part of the replacement.
                for (const value of this.data_.values()) {
                    if (!replacementValues.has(this.dehanceValue_(value))) {
                        this.delete(value);
                    }
                }
                // Add new values; values that are already present are a no-op.
                replacementValues.forEach(value => this.add(value));
            });
        } else if (other !== null && other !== undefined) {
            die(41, other);
        }
        return this;
    }
    toJSON() {
        return arrayFrom(this);
    }
    toString() {
        return "[object ObservableSet]";
    }
    [Symbol.iterator]() {
        return this.values();
    }
    get [Symbol.toStringTag]() {
        return "Set";
    }
}
// eslint-disable-next-line
var isObservableSet = /*#__PURE__*/ createInstanceofPredicate(
    "ObservableSet",
    ObservableSet,
);
function makeIterableForSet(iterator) {
    iterator[Symbol.toStringTag] = "SetIterator";
    return makeIterable(iterator);
}

const descriptorCache = /*#__PURE__*/ Object.create(null);
const REMOVE = "remove";
class ObservableObjectAdministration {
    constructor(
        target_,
        values_ = new Map(),
        name_,
        // Used anytime annotation is not explicitly provided
        defaultAnnotation_ = autoAnnotation,
    ) {
        this.target_ = void 0;
        this.values_ = void 0;
        this.name_ = void 0;
        this.defaultAnnotation_ = void 0;
        this.keysAtom_ = void 0;
        this.changeListeners_ = void 0;
        this.interceptors_ = void 0;
        this.proxy_ = void 0;
        this.isPlainObject_ = void 0;
        this.appliedAnnotations_ = void 0;
        this.pendingKeys_ = void 0;
        this.lazyComputedKeys_ = void 0;
        // `null` once all fields were read, so `toJS` can tell objects with `@observable accessor` fields apart
        this.lazyObservableKeys_ = void 0;
        this.target_ = target_;
        this.values_ = values_;
        this.name_ = name_;
        this.defaultAnnotation_ = defaultAnnotation_;
        this.keysAtom_ = new Atom(`${this.name_}.keys`);
        // Optimization: we use this frequently
        this.isPlainObject_ = isPlainObject(this.target_);
        if (!isAnnotation(this.defaultAnnotation_)) {
            die(`defaultAnnotation must be valid annotation`);
        }
        {
            // Prepare structure for tracking which fields were already annotated
            this.appliedAnnotations_ = {};
        }
    }
    getObservablePropValue_(key) {
        var _ref, _this$values_$get;
        // Hot path: single map lookup. Lazy entries (rare) take the materialise branch.
        const observable =
            (_ref =
                (_this$values_$get = this.values_.get(key)) != null
                    ? _this$values_$get
                    : this.materializeLazyComputed_(key)) != null
                ? _ref
                : this.materializeLazyObservable_(key);
        return observable.get();
    }
    materializeLazyComputed_(key) {
        var _this$lazyComputedKey;
        const factory =
            (_this$lazyComputedKey = this.lazyComputedKeys_) == null
                ? void 0
                : _this$lazyComputedKey.get(key);
        if (!factory) {
            return undefined;
        }
        this.lazyComputedKeys_.delete(key);
        if (this.lazyComputedKeys_.size === 0) {
            this.lazyComputedKeys_ = undefined;
        }
        const computed = factory();
        this.values_.set(key, computed);
        return computed;
    }
    materializeLazyObservable_(key) {
        var _this$lazyObservableK;
        const factory =
            (_this$lazyObservableK = this.lazyObservableKeys_) == null
                ? void 0
                : _this$lazyObservableK.get(key);
        if (!factory) {
            return undefined;
        }
        this.lazyObservableKeys_.delete(key);
        if (this.lazyObservableKeys_.size === 0) {
            this.lazyObservableKeys_ = null;
        }
        const observable = factory();
        this.values_.set(key, observable);
        return observable;
    }
    setObservablePropValue_(key, newValue) {
        var _ref2, _this$values_$get2;
        const observable =
            (_ref2 =
                (_this$values_$get2 = this.values_.get(key)) != null
                    ? _this$values_$get2
                    : this.materializeLazyComputed_(key)) != null
                ? _ref2
                : this.materializeLazyObservable_(key);
        if (observable instanceof ComputedValue) {
            observable.set(newValue);
            return true;
        }
        // intercept
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                type: UPDATE,
                object: this.proxy_ || this.target_,
                name: key,
                newValue,
            });
            if (!change) {
                return null;
            }
            newValue = change.newValue;
        }
        newValue = observable.prepareNewValue_(newValue);
        // notify spy & observers
        if (newValue !== globalState.UNCHANGED) {
            const notify = hasListeners(this);
            const notifySpy = isSpyEnabled();
            const change =
                notify || notifySpy
                    ? {
                          type: UPDATE,
                          observableKind: "object",
                          debugObjectName: this.name_,
                          object: this.proxy_ || this.target_,
                          oldValue: observable.value_,
                          name: key,
                          newValue,
                      }
                    : null;
            if (notifySpy) {
                spyReportStart(change);
            }
            observable.setNewValue_(newValue);
            if (notify) {
                notifyListeners(this, change);
            }
            if (notifySpy) {
                spyReportEnd();
            }
        }
        return true;
    }
    get_(key) {
        if (globalState.trackingDerivation && !hasProp(this.target_, key)) {
            // Key doesn't exist yet, subscribe for it in case it's added later
            this.has_(key);
        }
        return this.target_[key];
    }
    /**
     * @param {PropertyKey} key
     * @param {any} value
     * @param {Annotation|boolean} annotation true - use default annotation, false - copy as is
     * @param {boolean} proxyTrap whether it's called from proxy trap
     * @returns {boolean|null} true on success, false on failure (proxyTrap + non-configurable), null when cancelled by interceptor
     */
    set_(key, value, proxyTrap = false) {
        // Don't use .has(key) - we care about own
        if (hasProp(this.target_, key)) {
            // Existing prop
            if (this.values_.has(key)) {
                // Observable (can be intercepted)
                return this.setObservablePropValue_(key, value);
            } else if (proxyTrap) {
                // Non-observable - proxy
                return Reflect.set(this.target_, key, value);
            } else {
                // Non-observable
                this.target_[key] = value;
                return true;
            }
        } else {
            // New prop
            return this.extend_(
                key,
                { value, enumerable: true, writable: true, configurable: true },
                this.defaultAnnotation_,
                proxyTrap,
            );
        }
    }
    // Trap for "in"
    has_(key) {
        if (!globalState.trackingDerivation) {
            // Skip key subscription outside derivation
            return key in this.target_;
        }
        this.pendingKeys_ || (this.pendingKeys_ = new Map());
        let entry = this.pendingKeys_.get(key);
        if (!entry) {
            entry = new ObservableValue(
                key in this.target_,
                referenceEnhancer,
                `${this.name_}.${stringifyKey(key)}?`,
                false,
            );
            this.pendingKeys_.set(key, entry);
            entry.onBUOL = new Set([
                () => {
                    var _this$pendingKeys_;
                    return (_this$pendingKeys_ = this.pendingKeys_) == null
                        ? void 0
                        : _this$pendingKeys_.delete(key);
                },
            ]);
        }
        return entry.get();
    }
    /**
     * @param {PropertyKey} key
     * @param {PropertyDescriptor} descriptor
     * @param {Annotation|boolean} annotation true - use default annotation, false - copy as is
     * @param {boolean} proxyTrap whether it's called from proxy trap
     * @returns {boolean|null} true on success, false on failure (proxyTrap + non-configurable), null when cancelled by interceptor
     */
    extend_(key, descriptor, annotation, proxyTrap = false) {
        if (annotation === true) {
            annotation = this.defaultAnnotation_;
        }
        if (annotation === false) {
            return this.defineProperty_(key, descriptor, proxyTrap);
        }
        assertAnnotable(this, annotation, key);
        const outcome = annotation.extend_(this, key, descriptor, proxyTrap);
        if (outcome) {
            recordAnnotationApplied(this, annotation, key);
        }
        return outcome;
    }
    /**
     * @param {PropertyKey} key
     * @param {PropertyDescriptor} descriptor
     * @param {boolean} proxyTrap whether it's called from proxy trap
     * @returns {boolean|null} true on success, false on failure (proxyTrap + non-configurable), null when cancelled by interceptor
     */
    defineProperty_(key, descriptor, proxyTrap = false) {
        checkIfStateModificationsAreAllowed(this.keysAtom_);
        try {
            startBatch();
            // Delete
            const deleteOutcome = this.delete_(key);
            if (!deleteOutcome) {
                // Failure or intercepted
                return deleteOutcome;
            }
            // ADD interceptor
            if (hasInterceptors(this)) {
                const change = interceptChange(this, {
                    object: this.proxy_ || this.target_,
                    name: key,
                    type: ADD,
                    newValue: descriptor.value,
                });
                if (!change) {
                    return null;
                }
                const { newValue } = change;
                if (descriptor.value !== newValue) {
                    descriptor = assign({}, descriptor, { value: newValue });
                }
            }
            // Define
            if (proxyTrap) {
                if (!Reflect.defineProperty(this.target_, key, descriptor)) {
                    return false;
                }
            } else {
                defineProperty(this.target_, key, descriptor);
            }
            // Notify
            this.notifyPropertyAddition_(key, descriptor.value);
        } finally {
            endBatch();
        }
        return true;
    }
    // If original descriptor becomes relevant, move this to annotation directly
    defineObservableProperty_(key, value, enhancer, proxyTrap = false) {
        checkIfStateModificationsAreAllowed(this.keysAtom_);
        try {
            startBatch();
            // Delete
            const deleteOutcome = this.delete_(key);
            if (!deleteOutcome) {
                // Failure or intercepted
                return deleteOutcome;
            }
            // ADD interceptor
            if (hasInterceptors(this)) {
                const change = interceptChange(this, {
                    object: this.proxy_ || this.target_,
                    name: key,
                    type: ADD,
                    newValue: value,
                });
                if (!change) {
                    return null;
                }
                value = change.newValue;
            }
            const cachedDescriptor = getCachedObservablePropDescriptor(key);
            const descriptor = {
                configurable: globalState.safeDescriptors
                    ? this.isPlainObject_
                    : true,
                enumerable: true,
                get: cachedDescriptor.get,
                set: cachedDescriptor.set,
            };
            // Define
            if (proxyTrap) {
                if (!Reflect.defineProperty(this.target_, key, descriptor)) {
                    return false;
                }
            } else {
                defineProperty(this.target_, key, descriptor);
            }
            const observable = new ObservableValue(
                value,
                enhancer,
                "development" !== "production"
                    ? `${this.name_}.${key.toString()}`
                    : "ObservableObject.key",
                false,
            );
            this.values_.set(key, observable);
            // Notify (value possibly changed by ObservableValue)
            this.notifyPropertyAddition_(key, observable.value_);
        } finally {
            endBatch();
        }
        return true;
    }
    // If original descriptor becomes relevant, move this to annotation directly
    defineComputedProperty_(key, options, proxyTrap = false) {
        checkIfStateModificationsAreAllowed(this.keysAtom_);
        try {
            startBatch();
            // Delete
            const deleteOutcome = this.delete_(key);
            if (!deleteOutcome) {
                // Failure or intercepted
                return deleteOutcome;
            }
            // ADD interceptor
            if (hasInterceptors(this)) {
                const change = interceptChange(this, {
                    object: this.proxy_ || this.target_,
                    name: key,
                    type: ADD,
                    newValue: undefined,
                });
                if (!change) {
                    return null;
                }
            }
            options.name
                || (options.name =
                    "development" !== "production"
                        ? `${this.name_}.${key.toString()}`
                        : "ObservableObject.key");
            options.context = this.proxy_ || this.target_;
            const cachedDescriptor = getCachedObservablePropDescriptor(key);
            const descriptor = {
                configurable: globalState.safeDescriptors
                    ? this.isPlainObject_
                    : true,
                enumerable: false,
                get: cachedDescriptor.get,
                set: cachedDescriptor.set,
            };
            // Define
            if (proxyTrap) {
                if (!Reflect.defineProperty(this.target_, key, descriptor)) {
                    return false;
                }
            } else {
                defineProperty(this.target_, key, descriptor);
            }
            this.values_.set(key, new ComputedValue(options));
            // Notify
            this.notifyPropertyAddition_(key, undefined);
        } finally {
            endBatch();
        }
        return true;
    }
    /**
     * @param {PropertyKey} key
     * @param {PropertyDescriptor} descriptor
     * @param {boolean} proxyTrap whether it's called from proxy trap
     * @returns {boolean|null} true on success, false on failure (proxyTrap + non-configurable), null when cancelled by interceptor
     */
    delete_(key, proxyTrap = false) {
        checkIfStateModificationsAreAllowed(this.keysAtom_);
        // No such prop
        if (!hasProp(this.target_, key)) {
            return true;
        }
        // Intercept
        if (hasInterceptors(this)) {
            const change = interceptChange(this, {
                object: this.proxy_ || this.target_,
                name: key,
                type: REMOVE,
            });
            // Cancelled
            if (!change) {
                return null;
            }
        }
        // Delete
        try {
            var _this$pendingKeys_2;
            startBatch();
            const notify = hasListeners(this);
            const notifySpy = "development" !== "production" && isSpyEnabled();
            const observable = this.values_.get(key);
            // Value needed for spies/listeners
            let value = undefined;
            // Optimization: don't pull the value unless we will need it
            if (!observable && (notify || notifySpy)) {
                var _getDescriptor;
                value =
                    (_getDescriptor = getDescriptor(this.target_, key)) == null
                        ? void 0
                        : _getDescriptor.value;
            }
            // delete prop (do first, may fail)
            if (proxyTrap) {
                if (!Reflect.deleteProperty(this.target_, key)) {
                    return false;
                }
            } else {
                delete this.target_[key];
            }
            // Allow re-annotating this field
            if ("development" !== "production") {
                delete this.appliedAnnotations_[key];
            }
            // Clear observable
            if (observable) {
                this.values_.delete(key);
                // for computed, value is undefined
                if (observable instanceof ObservableValue) {
                    value = observable.value_;
                }
                // Notify: autorun(() => obj[key]), see #1796
                propagateChanged(observable);
            }
            // Notify "keys/entries/values" observers
            this.keysAtom_.reportChanged();
            // Notify "has" observers
            // "in" as it may still exist in proto
            (_this$pendingKeys_2 = this.pendingKeys_) == null
                || (_this$pendingKeys_2 = _this$pendingKeys_2.get(key)) == null
                || _this$pendingKeys_2.set(key in this.target_);
            // Notify spies/listeners
            if (notify || notifySpy) {
                const change = {
                    type: REMOVE,
                    observableKind: "object",
                    object: this.proxy_ || this.target_,
                    debugObjectName: this.name_,
                    oldValue: value,
                    name: key,
                };
                if ("development" !== "production" && notifySpy) {
                    spyReportStart(change);
                }
                if (notify) {
                    notifyListeners(this, change);
                }
                if ("development" !== "production" && notifySpy) {
                    spyReportEnd();
                }
            }
        } finally {
            endBatch();
        }
        return true;
    }
    notifyPropertyAddition_(key, value) {
        var _this$pendingKeys_3;
        const notify = hasListeners(this);
        const notifySpy = isSpyEnabled();
        if (notify || notifySpy) {
            const change =
                notify || notifySpy
                    ? {
                          type: ADD,
                          observableKind: "object",
                          debugObjectName: this.name_,
                          object: this.proxy_ || this.target_,
                          name: key,
                          newValue: value,
                      }
                    : null;
            if (notifySpy) {
                spyReportStart(change);
            }
            if (notify) {
                notifyListeners(this, change);
            }
            if (notifySpy) {
                spyReportEnd();
            }
        }
        (_this$pendingKeys_3 = this.pendingKeys_) == null
            || (_this$pendingKeys_3 = _this$pendingKeys_3.get(key)) == null
            || _this$pendingKeys_3.set(true);
        // Notify "keys/entries/values" observers
        this.keysAtom_.reportChanged();
    }
    ownKeys_() {
        this.keysAtom_.reportObserved();
        return ownKeys(this.target_);
    }
    keys_() {
        // Returns enumerable && own, but unfortunately keysAtom will report on ANY key change.
        // There is no way to distinguish between Object.keys(object) and Reflect.ownKeys(object) - both are handled by ownKeys trap.
        // We can either over-report in Object.keys(object) or under-report in Reflect.ownKeys(object)
        // We choose to over-report in Object.keys(object), because:
        // - typically it's used with simple data objects
        // - when symbolic/non-enumerable keys are relevant Reflect.ownKeys works as expected
        this.keysAtom_.reportObserved();
        return Object.keys(this.target_);
    }
}
function asObservableObject(target, options) {
    var _options$name;
    if (options && isObservableObject(target)) {
        die(`Options can't be provided for already observable objects.`);
    }
    if (hasProp(target, $mobx)) {
        if (
            !(
                getAdministration(target)
                instanceof ObservableObjectAdministration
            )
        ) {
            die(
                `Cannot convert '${getDebugName(target)}' into observable object:`
                    + `\nThe target is already observable of different type.`
                    + `\nExtending builtins is not supported.`,
            );
        }
        return target;
    }
    if (!Object.isExtensible(target)) {
        die(
            "Cannot make the designated object observable; it is not extensible",
        );
    }
    const name =
        (_options$name = options == null ? void 0 : options.name) != null
            ? _options$name
            : `${isPlainObject(target) ? "ObservableObject" : target.constructor.name}@${getNextId()}`;
    const adm = new ObservableObjectAdministration(
        target,
        new Map(),
        String(name),
        getAnnotationFromOptions(options),
    );
    addHiddenProp(target, $mobx, adm);
    return target;
}
const isObservableObjectAdministration =
    /*#__PURE__*/ createInstanceofPredicate(
        "ObservableObjectAdministration",
        ObservableObjectAdministration,
    );
function getCachedObservablePropDescriptor(key) {
    return (
        descriptorCache[key]
        || (descriptorCache[key] = {
            get() {
                return this[$mobx].getObservablePropValue_(key);
            },
            set(value) {
                return this[$mobx].setObservablePropValue_(key, value);
            },
        })
    );
}
function isObservableObject(thing) {
    if (isObject(thing)) {
        return isObservableObjectAdministration(thing[$mobx]);
    }
    return false;
}
function recordAnnotationApplied(adm, annotation, key) {
    {
        adm.appliedAnnotations_[key] = annotation;
    }
}
function assertAnnotable(adm, annotation, key) {
    // Valid annotation
    if (!isAnnotation(annotation)) {
        die(
            `Cannot annotate '${adm.name_}.${key.toString()}': Invalid annotation.`,
        );
    }
    /*
  // Configurable, not sealed, not frozen
  // Possibly not needed, just a little better error then the one thrown by engine.
  // Cases where this would be useful the most (subclass field initializer) are not interceptable by this.
  if (__DEV__) {
      const configurable = getDescriptor(adm.target_, key)?.configurable
      const frozen = Object.isFrozen(adm.target_)
      const sealed = Object.isSealed(adm.target_)
      if (!configurable || frozen || sealed) {
          const fieldName = `${adm.name_}.${key.toString()}`
          const requestedAnnotationType = annotation.annotationType_
          let error = `Cannot apply '${requestedAnnotationType}' to '${fieldName}':`
          if (frozen) {
              error += `\nObject is frozen.`
          }
          if (sealed) {
              error += `\nObject is sealed.`
          }
          if (!configurable) {
              error += `\nproperty is not configurable.`
              // Mention only if caused by us to avoid confusion
              if (hasProp(adm.appliedAnnotations!, key)) {
                  error += `\nTo prevent accidental re-definition of a field by a subclass, `
                  error += `all annotated fields of non-plain objects (classes) are not configurable.`
              }
          }
          die(error)
      }
  }
  */
    // Not annotated
    if (!isOverride(annotation) && hasProp(adm.appliedAnnotations_, key)) {
        const fieldName = `${adm.name_}.${key.toString()}`;
        const currentAnnotationType =
            adm.appliedAnnotations_[key].annotationType_;
        const requestedAnnotationType = annotation.annotationType_;
        die(
            `Cannot apply '${requestedAnnotationType}' to '${fieldName}':`
                + `\nThe field is already annotated with '${currentAnnotationType}'.`
                + `\nRe-annotating fields is not allowed.`
                + `\nUse 'override' annotation for methods overridden by subclass.`,
        );
    }
}

function getAtom(thing, property) {
    if (typeof thing === "object" && thing !== null) {
        // objects first: on a proxied object, the set/map checks would subscribe to missing keys
        const adm = thing[$mobx];
        if (isObservableObjectAdministration(adm)) {
            var _ref, _adm$values_$get;
            if (!property) {
                return die(26);
            }
            const observable =
                (_ref =
                    (_adm$values_$get = adm.values_.get(property)) != null
                        ? _adm$values_$get
                        : adm.materializeLazyComputed_(property)) != null
                    ? _ref
                    : adm.materializeLazyObservable_(property);
            if (!observable) {
                die(27, property, getDebugName(thing));
            }
            return observable;
        }
        if (isObservableArrayAdministration(adm)) {
            if (property !== undefined) {
                die(23);
            }
            return adm.atom_;
        }
        if (isObservableSet(thing)) {
            return thing.atom_;
        }
        if (isObservableMap(thing)) {
            if (property === undefined) {
                return thing.keysAtom_;
            }
            const observable =
                thing.data_.get(property) || thing.hasMap_.get(property);
            if (!observable) {
                die(25, property, getDebugName(thing));
            }
            return observable;
        }
        if (isObservableObject(thing)) {
            return getAtom(thing, property);
        }
        if (isAtom(thing) || isComputedValue(thing) || isReaction(thing)) {
            return thing;
        }
    } else if (isFunction(thing)) {
        if (isReaction(thing[$mobx])) {
            // disposer function
            return thing[$mobx];
        }
    }
    die(28);
}
function getAdministration(thing, property) {
    if (!thing) {
        die(29);
    }
    if (property !== undefined) {
        return getAdministration(getAtom(thing, property));
    }
    if (isAtom(thing) || isComputedValue(thing) || isReaction(thing)) {
        return thing;
    }
    if (isObservableMap(thing) || isObservableSet(thing)) {
        return thing;
    }
    if (thing[$mobx]) {
        return thing[$mobx];
    }
    die(24, thing);
}
function getDebugName(thing, property) {
    let named;
    if (property !== undefined) {
        named = getAtom(thing, property);
    } else if (isAction(thing)) {
        return thing.name;
    } else if (
        isObservableObject(thing)
        || isObservableMap(thing)
        || isObservableSet(thing)
    ) {
        named = getAdministration(thing);
    } else {
        // valid for arrays as well
        named = getAtom(thing);
    }
    return named.name_;
}
/**
 * Helper function for initializing observable structures, it applies:
 * 1. allowStateChanges so we don't violate enforceActions.
 * 2. untracked so we don't accidentaly subscribe to anything observable accessed during init in case the observable is created inside derivation.
 * 3. batch to avoid state version updates
 */
function initObservable(cb) {
    const derivation = untrackedStart();
    const allowStateChanges = allowStateChangesStart(true);
    startBatch();
    try {
        return cb();
    } finally {
        endBatch();
        {
            allowStateChangesEnd(allowStateChanges);
        }
        untrackedEnd(derivation);
    }
}

const toString = objectPrototype.toString;
function deepEqual(a, b, depth = -1) {
    return eq(a, b, depth);
}
// Copied from https://github.com/jashkenas/underscore/blob/5c237a7c682fb68fd5378203f0bf22dce1624854/underscore.js#L1186-L1289
// Modified: "Deep compare objects" part to iterate over keys in forward order instead of reverse order.
//
// Internal recursive comparison function for `isEqual`.
function eq(a, b, depth, aStack, bStack) {
    // Identical objects are equal. `0 === -0`, but they aren't identical.
    // See the [Harmony `egal` proposal](http://wiki.ecmascript.org/doku.php?id=harmony:egal).
    if (a === b) {
        return a !== 0 || 1 / a === 1 / b;
    }
    // `null` or `undefined` only equal to itself (strict comparison).
    if (a == null || b == null) {
        return false;
    }
    // `NaN`s are equivalent, but non-reflexive.
    if (a !== a) {
        return b !== b;
    }
    // Exhaust primitive checks
    const type = typeof a;
    if (type !== "function" && type !== "object" && typeof b != "object") {
        return false;
    }
    // Compare `[[Class]]` names.
    const className = toString.call(a);
    if (className !== toString.call(b)) {
        return false;
    }
    switch (className) {
        // Strings, numbers, regular expressions, dates, and booleans are compared by value.
        case "[object RegExp]":
        // RegExps are coerced to strings for comparison (Note: '' + /a/i === '/a/i')
        case "[object String]":
            // Primitives and their corresponding object wrappers are equivalent; thus, `"5"` is
            // equivalent to `new String("5")`.
            return "" + a === "" + b;
        case "[object Number]":
            // `NaN`s are equivalent, but non-reflexive.
            // Object(NaN) is equivalent to NaN.
            if (+a !== +a) {
                return +b !== +b;
            }
            // An `egal` comparison is performed for other numeric values.
            return +a === 0 ? 1 / +a === 1 / b : +a === +b;
        case "[object Date]":
        case "[object Boolean]":
            // Coerce dates and booleans to numeric primitive values. Dates are compared by their
            // millisecond representations. Note that invalid dates with millisecond representations
            // of `NaN` are not equivalent.
            return +a === +b;
        case "[object Symbol]":
            return (
                typeof Symbol !== "undefined"
                && Symbol.valueOf.call(a) === Symbol.valueOf.call(b)
            );
        case "[object Map]":
        case "[object Set]":
            // Maps and Sets are unwrapped to arrays of entry-pairs, adding an incidental level.
            // Hide this extra level by increasing the depth.
            if (depth >= 0) {
                depth++;
            }
            break;
    }
    // Unwrap any wrapped objects.
    a = unwrap(a);
    b = unwrap(b);
    const areArrays = className === "[object Array]";
    if (!areArrays) {
        if (typeof a != "object" || typeof b != "object") {
            return false;
        }
        // Objects with different constructors are not equivalent, but `Object`s or `Array`s
        // from different frames are.
        const aCtor = a.constructor,
            bCtor = b.constructor;
        if (
            aCtor !== bCtor
            && !(
                isFunction(aCtor)
                && aCtor instanceof aCtor
                && isFunction(bCtor)
                && bCtor instanceof bCtor
            )
            && "constructor" in a
            && "constructor" in b
        ) {
            return false;
        }
    }
    if (depth === 0) {
        return false;
    } else if (depth < 0) {
        depth = -1;
    }
    // Assume equality for cyclic structures. The algorithm for detecting cyclic
    // structures is adapted from ES 5.1 section 15.12.3, abstract operation `JO`.
    // Initializing stack of traversed objects.
    // It's done here since we only need them for objects and arrays comparison.
    aStack = aStack || [];
    bStack = bStack || [];
    let length = aStack.length;
    while (length--) {
        // Linear search. Performance is inversely proportional to the number of
        // unique nested structures.
        if (aStack[length] === a) {
            return bStack[length] === b;
        }
    }
    // Add the first object to the stack of traversed objects.
    aStack.push(a);
    bStack.push(b);
    // Recursively compare objects and arrays.
    if (areArrays) {
        // Compare array lengths to determine if a deep comparison is necessary.
        length = a.length;
        if (length !== b.length) {
            return false;
        }
        // Deep compare the contents, ignoring non-numeric properties.
        while (length--) {
            if (!eq(a[length], b[length], depth - 1, aStack, bStack)) {
                return false;
            }
        }
    } else {
        // Deep compare objects.
        const keys = Object.keys(a);
        const _length = keys.length;
        // Ensure that both objects contain the same number of properties before comparing deep equality.
        if (Object.keys(b).length !== _length) {
            return false;
        }
        for (let i = 0; i < _length; i++) {
            // Deep compare each member
            const key = keys[i];
            if (!(
                hasProp(b, key) && eq(a[key], b[key], depth - 1, aStack, bStack)
            )) {
                return false;
            }
        }
    }
    // Remove the first object from the stack of traversed objects.
    aStack.pop();
    bStack.pop();
    return true;
}
function unwrap(a) {
    if (isObservableArray(a)) {
        return a.slice();
    }
    if (isES6Map(a) || isObservableMap(a)) {
        return arrayFrom(a.entries());
    }
    if (isES6Set(a) || isObservableSet(a)) {
        return arrayFrom(a.entries());
    }
    return a;
}

var _globalThis$Iterator;
// safely get iterator prototype if available
const maybeIteratorPrototype =
    ((_globalThis$Iterator = globalThis.Iterator) == null
        ? void 0
        : _globalThis$Iterator.prototype) || {};
function makeIterable(iterator) {
    iterator[Symbol.iterator] = getSelf;
    return assign(Object.create(maybeIteratorPrototype), iterator);
}
function getSelf() {
    return this;
}

function isAnnotation(thing) {
    return (
        // Can be function
        thing instanceof Object
        && typeof thing.annotationType_ === "string"
        && isFunction(thing.make_)
        && isFunction(thing.extend_)
    );
}

/**
 * (c) Michel Weststrate 2015 - 2020
 * MIT Licensed
 *
 * Welcome to the mobx sources! To get a global overview of how MobX internally works,
 * this is a good place to start:
 * https://medium.com/@mweststrate/becoming-fully-reactive-an-in-depth-explanation-of-mobservable-55995262a254#.xvbh6qd74
 *
 * Source folders:
 * ===============
 *
 * - api/     Most of the public static methods exposed by the module can be found here.
 * - core/    Implementation of the MobX algorithm; atoms, derivations, reactions, dependency trees, optimizations. Cool stuff can be found here.
 * - types/   All the magic that is need to have observable objects, arrays and values is in this folder. Including the modifiers like `asFlat`.
 * - utils/   Utility stuff.
 *
 */
{
    const g = globalThis;
    ["Symbol", "Map", "Set", "Proxy"].forEach(m => {
        if (typeof g[m] === "undefined") {
            die(`MobX requires global '${m}' to be available or polyfilled`);
        }
    });
}
if (typeof __MOBX_DEVTOOLS_GLOBAL_HOOK__ === "object") {
    // See: https://github.com/andykog/mobx-devtools/
    __MOBX_DEVTOOLS_GLOBAL_HOOK__.injectMobx({
        spy,
        extras: { getDebugName },
        $mobx,
    });
}

configure({ isolateGlobalState: true });

/** @import GLib from 'gi://GLib' */
/**
 * @param {string} uri
 * @returns {Promise<string>} The file contents.
 * @throws {GLib.Error} If the file cannot be read or contains invalid UTF-8 data.
 */
async function read_text_file(uri) {
    const file = Gio$1.File.new_for_uri(uri);
    /** @type {Promise<ReturnType<typeof file.load_contents_finish>[1]>} */
    const promise = new Promise(
        (resolve, reject) =>
            void file.load_contents_async(null, (_, result) => {
                try {
                    const [, bytes] = file.load_contents_finish(result);
                    resolve(bytes);
                } catch (error) {
                    reject(error);
                }
            }),
    );
    const bytes = await promise;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** The applet's `metadata.json`, available at import time. Not to be passed to Cinnamon's applet built-ins, which get the `metadata` given to `main` instead. */
const metadata = JSON.parse(
    await read_text_file(
        // Relative to the bundle, which sits next to `metadata.json`
        GLib$1.Uri.resolve_relative(
            import.meta.url,
            "metadata.json",
            GLib$1.UriFlags.NONE,
        ),
    ),
);

const Gettext = imports.gettext;
Gettext.bindtextdomain(metadata.uuid, `${GLib$1.get_user_data_dir()}/locale`);
/** Translates the given text in the currently set system language using the applet's gettext domain. */
function _(text) {
    return Gettext.dgettext(metadata.uuid, text);
}

/** A global logger for Cinnamon Looking Glass, which also notifies, except `debug` */
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const Util$1 = imports.misc.util;
const { PACKAGE_VERSION } = imports.misc.config;
const { Gio, GLib, St } = imports.gi;
const _ICONS_SIZE = 24;
/**
 * As `Main.notify`, `Main.warningNotify` and `Main.criticalNotify`, except `info` kept in the history like the notifications of applications
 * Source: /usr/share/cinnamon/js/ui/main.js on v6.6.9
 */
const _LEVELS = {
    info: {
        icon_name: null,
        urgency: MessageTray.Urgency.NORMAL,
        is_transient: false,
    },
    warning: {
        icon_name: "dialog-warning",
        urgency: MessageTray.Urgency.HIGH,
        is_transient: false,
    },
    error: {
        icon_name: "dialog-error",
        urgency: MessageTray.Urgency.CRITICAL,
        is_transient: false,
    },
};
function _get_log_prefix() {
    return `${_(metadata.name)}${_(":")} `;
}
/** Built here, as not all of `Main.notify`, `Main.warningNotify` and `Main.criticalNotify` return the notification to add the buttons to */
function _notify(message, buttons, level) {
    const { icon_name, urgency, is_transient } = _LEVELS[level];
    // @ts-expect-error: `SystemNotificationSource` takes no argument
    const source = new MessageTray.SystemNotificationSource();
    Main.messageTray.add(source);
    const notification = new MessageTray.Notification(
        source,
        _(metadata.name),
        message,
        icon_name === null
            ? {}
            : {
                  icon: new St.Icon({
                      icon_name,
                      icon_type: St.IconType.SYMBOLIC,
                      icon_size: _ICONS_SIZE,
                  }),
              },
    );
    notification.setTransient(is_transient);
    notification.setUrgency(urgency);
    notification.setResident(buttons.length > 1); // So that one button does not dismiss the others
    for (const [index, { label }] of buttons.entries())
        notification.addButton(String(index), label);
    notification.connect(
        "action-invoked",
        (_notification, id) => void buttons[Number(id)].on_click(),
    );
    source.notify(notification);
}
function info(message, buttons = []) {
    global.log(_get_log_prefix() + message);
    _notify(message, buttons, "info");
}
function warn(message, buttons = []) {
    global.logWarning(_get_log_prefix() + message);
    _notify(message, buttons, "warning");
}
function exception(failure, error, format_stack = stack => stack) {
    const is_error = error instanceof Error || error instanceof GLib.Error;
    let cause;
    if (is_error) cause = error.message;
    else
        try {
            cause = String(error);
        } catch {
            cause = "Unknown error, whose value cannot be displayed.";
        }
    const message = `${failure}\n\n${cause}`;
    const stack = is_error
        ? // @ts-expect-error: `GLib.Error` has `stack` at runtime
          error.stack.trimEnd()
        : undefined;
    global.logError(
        `${_get_log_prefix()}${failure}\n${cause}${stack === undefined ? "" : `\n${stack}`}`,
    );
    const issue_fields = {
        template: "01_bug_report.yml",
        title: `${metadata.uuid}: ${failure}`,
        applet_version: metadata.version,
        cinnamon_version: PACKAGE_VERSION,
        distribution: GLib.get_os_info("PRETTY_NAME") ?? "",
        "what-happened":
            stack === undefined
                ? message
                : `${message}\n\n\`\`\`\n${format_stack(stack)}\n\`\`\``,
    };
    const URL =
        "https://github.com/linuxmint/cinnamon-spices-applets/issues/new";
    const issue_query = Object.entries(issue_fields)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join("&");
    _notify(
        message,
        [
            {
                label: _("Report the issue"),
                on_click: () =>
                    void Gio.AppInfo.launch_default_for_uri(
                        `${URL}?${issue_query}`,
                        null,
                    ),
            },
            {
                label: _("Open error log"),
                on_click: () => void Util$1.spawn(["cinnamon-looking-glass"]),
            },
        ],
        "error",
    );
}

const { AppletSettings } = imports.ui.settings;
/** A wrapper for Cinnamon's `imports.ui.settings.AppletSettings`, providing full type-safety via its `settings-schema.json` mapping. */
class Applet_settings {
    /** The names of the settings handled by `get`, `set` and `subscribe`. */
    keys;
    _settings;
    _applet;
    _subscribed_buttons_callbacks = new Set();
    /**
     * @param applet - It cannot have a property named as a button callback of the schema.
     * @param uuid - The UUID of the applet.
     * @throws {Error} If Cinnamon failed to load the settings.
     */
    constructor(applet, uuid) {
        this._applet = applet;
        this._settings = new AppletSettings({}, uuid, applet.instance_id);
        if (!this._settings.isReady)
            throw new Error(
                `Cinnamon failed to load the settings of ${uuid}, see its logs`,
            );
        const data = this._settings.settingsData;
        this.keys = Object.keys(data).filter(
            key =>
                data[key] instanceof Object
                && "type" in data[key]
                && "default" in data[key],
        );
    }
    /**
     * Defines a function to be called when the setting value is modified via the UI widget.
     * @param key - The name of the setting to subscribe to.
     * @param callback - the function called with the new value.
     */
    subscribe(key, callback) {
        this._settings.connect(
            `changed::${key}`,
            (_settings, _key, _old_value, value) => void callback(value),
        );
    }
    /**
     * @param key - The name of the setting to set.
     * @param value - The new value.
     */
    set(key, value) {
        this._settings.setValue(key, value);
    }
    /**
     * @param key - The name of the setting to get.
     * @returns The current value of the setting.
     */
    get(key) {
        return this._settings.getValue(key);
    }
    /**
     * Defines a function to be called when a settings button is clicked in the UI.
     * @param key - The name of the button setting to bind to.
     * @param callback - The function called when the button is clicked.
     */
    subscribe_to_button(key, callback) {
        this._applet[key] = callback;
        this._subscribed_buttons_callbacks.add(key);
    }
    /** Removes all subscriptions. */
    dispose() {
        for (const key of this._subscribed_buttons_callbacks)
            delete this._applet[key];
        this._settings.finalize();
    }
}

const [_MAJOR, _MINOR, _PATCH] =
    imports.misc.config.PACKAGE_VERSION.split(".").map(Number);
/**
 * @param {number} major
 * @param {number} minor
 * @param {number} patch
 * @returns {boolean} `true` if the running Cinnamon is this version or a later one
 */
function is_at_least(major, minor, patch) {
    if (_MAJOR !== major) return _MAJOR > major;
    if (_MINOR !== minor) return _MINOR > minor;
    return _PATCH >= patch;
}

/**
 * All integers.
 * @typedef {{
 *     year: number,
 *     month: number,
 *     day: number,
 * }} Calendar_date
 *
 * All integers.
 * @typedef {{
 *     hour: number,
 *     minute: number,
 *     second: number,
 * }} Clock_time
 *
 * @typedef {{
 *     date: Calendar_date,
 *     time: Clock_time,
 * }} Datetime
 */
/** @type {GLib.TimeZone | null} */
let cached_timezone = null;
/**
 * @param {string} timezone
 * @returns {GLib.TimeZone | null} `null` if unknown to GLib.
 */
function _get_glib_timezone(timezone) {
    if (timezone !== cached_timezone?.get_identifier())
        cached_timezone = GLib$1.TimeZone.new_identifier(timezone);
    return cached_timezone;
}
const MILLISECONDS_PER_SECOND = 1e3;
/**
 * @param {number} time - Unix timestamp in integer seconds (s).
 * @param {string} timezone - IANA.
 * @returns {Datetime | null} Local time in the given timezone, `null` if the timezone is unknown to GLib.
 */
function convert_unix_to_local_datetime(time, timezone) {
    const glib_timezone = _get_glib_timezone(timezone);
    if (glib_timezone === null) return null;
    const interval = glib_timezone.find_interval(
        GLib$1.TimeType.UNIVERSAL,
        time,
    );
    const offset = glib_timezone.get_offset(interval);
    const date = new Date((time + offset) * MILLISECONDS_PER_SECOND);
    return {
        date: {
            year: date.getUTCFullYear(),
            month: date.getUTCMonth() + 1,
            day: date.getUTCDate(),
        },
        time: {
            hour: date.getUTCHours(),
            minute: date.getUTCMinutes(),
            second: date.getUTCSeconds(),
        },
    };
}
/**
 * If the local time does not exist (typically daylight savings transition), the value is interpreted as universal time instead, landing at or before the transition instant, within a single daylight saving step of it (at most 60 min for any current IANA zone).
 * If the local time happens twice (typically at the end of daylight saving time), the standard time one is taken.
 * @param {Readonly<Datetime>} datetime - Local time in the given timezone.
 * @param {string} timezone - IANA.
 * @returns {number | null} Unix timestamp in integer seconds (s), `null` if the timezone is unknown to GLib.
 */
function convert_local_datetime_to_unix(datetime, timezone) {
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = datetime;
    const biased_unix =
        Date.UTC(year, month - 1, day, hour, minute, second)
        / MILLISECONDS_PER_SECOND;
    const glib_tz = _get_glib_timezone(timezone);
    if (glib_tz === null) return null;
    let interval = glib_tz.find_interval(GLib$1.TimeType.STANDARD, biased_unix);
    if (interval === -1)
        interval = glib_tz.find_interval(
            GLib$1.TimeType.UNIVERSAL,
            biased_unix,
        );
    return biased_unix - glib_tz.get_offset(interval);
}

const { keybindingManager } = imports.ui.main;
let names_count = 0;
/**
 * @param keybinding - Format of Cinnamon's keybinding setting (e.g. `<Super>F1`), several separated by `::`.
 * @returns Disposer
 * @throws {Error} If Cinnamon could not bind it, e.g. empty or already in use.
 */
function bind(keybinding, callback) {
    const name = `${metadata.uuid}-${names_count++}`;
    if (!keybindingManager.addHotKey(name, keybinding, callback))
        throw new Error(`Keybinding "${keybinding}" could not be bound`);
    return () => void keybindingManager.removeHotKey(name);
}

/**
 * Source: /usr/share/cinnamon/js/misc/screenSaver.js
 * @type {{ ScreenSaverProxy: () => {
 *     screenSaverActive: boolean,
 *     connectSignal: (
 *         signal_name: 'ActiveChanged',
 *         callback: (proxy: unknown, sender_name: string, args: [is_active: boolean]) => void,
 *     ) => number,
 *     disconnectSignal: (signal_id: number) => void,
 *     g_name_owner: string | null,
 *     connect: (signal_name: 'notify::g-name-owner', callback: () => void) => number,
 *     disconnect: (handler_id: number) => void,
 * } }}
 */
// @ts-expect-error: Cinnamon provides this module
const { ScreenSaverProxy } = imports.misc.screenSaver;
/** The lock state is only learned from the changes signaled after the creation, so the result is to be kept rather than recreated. */
function create_session_lock() {
    const proxy = ScreenSaverProxy();
    /** @returns {boolean} `true` if the screen is locked, `false` otherwise */
    function get() {
        return proxy.screenSaverActive;
    }
    /**
     * @param {(is_locked: boolean) => void} callback
     * @returns {() => void} Disposer
     */
    function subscribe(callback) {
        const signal_id = proxy.connectSignal(
            "ActiveChanged",
            (_proxy, _sender_name, [is_active]) => void callback(is_active),
        );
        // A lock screen that crashes never signals its unlocking
        const handler_id = proxy.connect("notify::g-name-owner", () => {
            if (!proxy.g_name_owner) callback(false);
        });
        return () => {
            proxy.disconnectSignal(signal_id);
            proxy.disconnect(handler_id);
        };
    }
    return {
        /**
         * Resolves once the session is unlocked, immediately if it already is.
         * @returns {Promise<void>}
         */
        async wait_if_locked() {
            return new Promise(resolve => {
                if (!get()) return void resolve();
                const unsubscribe = subscribe(is_locked => {
                    if (is_locked) return;
                    unsubscribe();
                    resolve();
                });
            });
        },
    };
}

/**
 * The keys of the system schemas used, with their value type.
 * @typedef {{
 *     'org.x.apps.portal': {
 *         'color-scheme': string,
 *     },
 *     'org.cinnamon.desktop.interface': {
 *         'cursor-theme': string,
 *         'gtk-theme': string,
 *         'icon-theme': string,
 *     },
 *     'org.cinnamon.theme': {
 *         'name': string,
 *     },
 *     'org.cinnamon.desktop.background': {
 *         'picture-uri': string,
 *         'picture-options': string,
 *         'color-shading-type': string,
 *         'primary-color': string,
 *         'secondary-color': string,
 *     },
 *     'org.cinnamon.desktop.background.slideshow': {
 *         'slideshow-enabled': boolean,
 *         'image-source': string,
 *         'delay': number,
 *         'random-order': boolean,
 *     },
 * }} Schemas
 */
/**
 * @template M
 * @typedef {{
 *     [K in keyof M]: M[K] extends readonly [infer S extends keyof Schemas, infer G, unknown]
 *         ? Schemas[S][G & keyof Schemas[S]]
 *         : never
 * }} Settings_types
 */
/**
 * GSettings keys under names of our own.
 * @template {Record<string, {
 *     [S in keyof Schemas]: {
 *         [G in keyof Schemas[S]]: readonly [
 *             S,
 *             G,
 *             Schemas[S][G] extends string ? 's'
 *                 : Schemas[S][G] extends boolean ? 'b'
 *                 : Schemas[S][G] extends number ? 'i'
 *                 : never,
 *         ]
 *     }[keyof Schemas[S]]
 * }[keyof Schemas]>} M - Name → schema id, key, GVariant type
 * @implements {Disposable}
 */
class Gsettings {
    /**
     * The names of the settings handled by `get`, `set` and `subscribe`.
     * @readonly @type {KeysOf<Settings_types<M>>}
     */
    keys;
    /** @private @readonly @type {M} */ _keys_mapping;
    /** @private @readonly @type {Record<string, Gio.Settings>} */ _settings =
        {};
    /** @private @readonly @type {(() => void)[]} */ _disconnectors = [];
    /** @param {M} keys_mapping */
    constructor(keys_mapping) {
        this._keys_mapping = keys_mapping;
        this.keys = /** @type {(keyof M)[]} */ (Object.keys(keys_mapping));
        for (const [schema_id] of Object.values(keys_mapping))
            this._settings[schema_id] ??= Gio$1.Settings.new(schema_id);
    }
    /**
     * @template {keyof M} K
     * @param {K} key
     * @returns {Settings_types<M>[K]}
     * @throws {Error} If the setting is not available.
     */
    get(key) {
        const [schema_id, gsettings_key] = this._keys_mapping[key];
        return /** @type {Settings_types<M>[K]} */ (
            this._settings[schema_id].get_value(gsettings_key).deepUnpack()
        );
    }
    /**
     * @template {keyof M} K
     * @param {K} key
     * @param {Settings_types<M>[K]} value
     * @returns {void}
     * @throws {Error} If the setting is not writable.
     */
    set(key, value) {
        // Widens the type as the `GLib.Variant` typings cannot parse a generic signature
        /** @type {readonly [string, string, 's' | 'b' | 'i']} */
        const [schema_id, gsettings_key, variant_type] =
            this._keys_mapping[key];
        const success = this._settings[schema_id].set_value(
            gsettings_key,
            new GLib$1.Variant(variant_type, value),
        );
        if (!success)
            throw new Error(`Setting "${gsettings_key}" is not writable`);
    }
    /**
     * Calls back once the running code completes, with the value at that time, so never during a `set`. A call already pending may still happen after disposal.
     * @template {keyof M} K
     * @param {K} key
     * @param {(value: Settings_types<M>[K]) => void} callback
     * @returns {void}
     */
    subscribe(key, callback) {
        const [schema_id, gsettings_key] = this._keys_mapping[key];
        const settings = this._settings[schema_id];
        const signal_id = settings.connect(
            `changed::${gsettings_key}`,
            () =>
                void Promise.resolve().then(() => void callback(this.get(key))),
        );
        this._disconnectors.push(() => void settings.disconnect(signal_id));
    }
    /** Removes all subscriptions. */
    dispose() {
        for (const disconnect of this._disconnectors) disconnect();
    }
}

const _KEYS_MAPPING$1 = /** @type {const} */ ({
    is_slideshow: [
        "org.cinnamon.desktop.background.slideshow",
        "slideshow-enabled",
        "b",
    ],
    slideshow_source: [
        "org.cinnamon.desktop.background.slideshow",
        "image-source",
        "s",
    ],
    /** In minutes. */
    slideshow_delay: [
        "org.cinnamon.desktop.background.slideshow",
        "delay",
        "i",
    ],
    is_slideshow_random: [
        "org.cinnamon.desktop.background.slideshow",
        "random-order",
        "b",
    ],
    /** While a slideshow plays, its current image, overwritten at its next one. */
    picture_file: ["org.cinnamon.desktop.background", "picture-uri", "s"],
    picture_aspect: ["org.cinnamon.desktop.background", "picture-options", "s"],
    color_shading: [
        "org.cinnamon.desktop.background",
        "color-shading-type",
        "s",
    ],
    primary_color: ["org.cinnamon.desktop.background", "primary-color", "s"],
    secondary_color: [
        "org.cinnamon.desktop.background",
        "secondary-color",
        "s",
    ],
});
function create_system_backgrounds() {
    return new Gsettings(_KEYS_MAPPING$1);
}

const _KEYS_MAPPING = /** @type {const} */ ({
    color_scheme: ["org.x.apps.portal", "color-scheme", "s"],
    mouse_pointer: ["org.cinnamon.desktop.interface", "cursor-theme", "s"],
    applications: ["org.cinnamon.desktop.interface", "gtk-theme", "s"],
    icons: ["org.cinnamon.desktop.interface", "icon-theme", "s"],
    desktop: ["org.cinnamon.theme", "name", "s"],
});
function create_system_themes() {
    return new Gsettings(_KEYS_MAPPING);
}

/** @returns {string} */
function get$1() {
    return GLib$1.TimeZone.new_local().get_identifier(); // DBus is slower
}
/**
 * @param {(timezone: string) => void} callback
 * @returns {() => void} Disposer
 */
function subscribe$1(callback) {
    const subscription_id = Gio$1.DBus.system.signal_subscribe(
        /** sender */ "org.freedesktop.timedate1",
        /** interface_name */ "org.freedesktop.DBus.Properties",
        /** member */ "PropertiesChanged",
        /** object_path */ "/org/freedesktop/timedate1",
        /** arg0 */ "org.freedesktop.timedate1",
        /** flags */ Gio$1.DBusSignalFlags.NONE,
        /** callback */ (
            _connection,
            _sender_name,
            _object_path,
            _interface_name,
            _signal_name,
            /** @type {GLib.Variant<'(sa{sv}as)'>} */ parameters,
        ) => {
            const changed_properties = parameters.deep_unpack()[1];
            if (!("Timezone" in changed_properties)) return;
            const timezone = /** @type {string} */ (
                changed_properties.Timezone.deep_unpack()
            );
            callback(timezone);
        },
    );
    return () => void Gio$1.DBus.system.signal_unsubscribe(subscription_id);
}

const { CinnamonDesktop } = imports.gi;
const _MICROSECONDS_PER_SECOND = 1e6;
/** In seconds (s), well above the gradual corrections of NTP (at most 0.5 ms per second) */
const _JUMP_TOLERANCE = 1;
/** @returns {number} Unix timestamp in seconds (s) */
function get() {
    return GLib$1.get_real_time() / _MICROSECONDS_PER_SECOND;
}
/** @returns {number} Time in seconds (s) since an arbitrary point, which never jumps and stands still during sleep */
function _get_monotonic() {
    return GLib$1.get_monotonic_time() / _MICROSECONDS_PER_SECOND;
}
/**
 * Calls back immediately when the wall time is changed (set by user, network or sleep wake up).
 * @param {() => void} callback
 * @returns {() => void} Disposer
 */
function subscribe(callback) {
    const wall_clock = new CinnamonDesktop.WallClock();
    // The default format follows Cinnamon's "Display seconds" setting, which would call back every second.
    wall_clock.set_format_string("%H:%M");
    // It also calls back at each minute, ignored as only a change shifts the wall clock from the monotonic one
    let offset = get() - _get_monotonic();
    wall_clock.connect("notify::clock", () => {
        const new_offset = get() - _get_monotonic();
        if (Math.abs(new_offset - offset) > _JUMP_TOLERANCE) callback();
        offset = new_offset;
    });
    return () => void wall_clock.run_dispose();
}

// shortcuts for easier to read formulas
const { PI, sin, cos, asin, atan2: atan, acos, sqrt, abs, round } = Math;
const rad = PI / 180;

// date/time constants and conversions

const dayMs = 1000 * 60 * 60 * 24;
const J1970 = 2440588;
const J2000 = 2451545;

function fromJulian(j) {
    return new Date((j + 0.5 - J1970) * dayMs);
}
function toDays(date) {
    return date.valueOf() / dayMs - 0.5 + J1970 - J2000;
}

// ΔT = TT − UT in seconds (Espenak & Meeus polynomial fits, good ~1900–2150). The Meeus position
// series are defined in Terrestrial Time, but SunCalc's input Dates are UT — so the position math
// runs on days-since-J2000 shifted by deltaT, while sidereal time stays on UT. ~69 s today;
// negligible for the Sun (<0.001°), real for the Moon. d only needs ~month accuracy here (ΔT
// changes <1 s/yr), so the decimal year is derived arithmetically from d rather than from the Date.
function deltaT(d) {
    const y = 2000 + d / 365.2425;
    let t;
    if (y < 1920) {
        t = y - 1900;
        return (
            -2.79
            + t * (1.494119 + t * (-0.0598939 + t * (0.0061966 - t * 0.000197)))
        );
    }
    if (y < 1941) {
        t = y - 1920;
        return 21.2 + t * (0.84493 + t * (-0.0761 + t * 0.0020936));
    }
    if (y < 1961) {
        t = y - 1950;
        return 29.07 + t * (0.407 + t * (-1 / 233 + t / 2547));
    }
    if (y < 1986) {
        t = y - 1975;
        return 45.45 + t * (1.067 + t * (-1 / 260 - t / 718));
    }
    if (y < 2005) {
        t = y - 2000;
        return (
            63.86
            + t
                * (0.3345
                    + t
                        * (-0.060374
                            + t
                                * (0.0017275
                                    + t * (0.000651814 + t * 0.00002373599))))
        );
    }
    if (y < 2050) {
        t = y - 2000;
        return 62.92 + t * (0.32217 + t * 0.005589);
    }
    t = (y - 1820) / 100;
    return -20 + 32 * t * t - 0.5628 * (2150 - y);
}
function toDaysTT(d) {
    return d + deltaT(d) / 86400;
}
function altitude(H, phi, dec) {
    return asin(sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(H));
}

// Greenwich mean sidereal time, formula 12.4 of Meeus (linear term; sub-arcsec T^2/T^3 dropped)
function siderealTime(d, lw) {
    return rad * (280.46061837 + 360.98564736629 * d) - lw;
}

// general sun calculations

// Sun's apparent equatorial coordinates, Meeus ch. 25. d = days since J2000 (TT); t = Julian centuries.
function sunCoords(d) {
    const t = d / 36525;
    const L0 = rad * (280.46646 + t * (36000.76983 + t * 0.0003032)); // 25.2 geometric mean longitude
    const M = rad * (357.52911 + t * (35999.05029 - t * 0.0001537)); // 25.3 mean anomaly
    const sinM = sin(M);
    const cosM = cos(M);
    const C =
        rad
        * ((1.914602 - t * (0.004817 + t * 0.000014)) * sinM // equation of center
            + (0.019993 - 0.000101 * t) * 2 * sinM * cosM
            + 0.000289 * sinM * (3 - 4 * sinM * sinM));
    const Om = rad * (125.04 - 1934.136 * t); // longitude of the ascending node
    const L = L0 + C - rad * (0.00569 + 0.00478 * sin(Om)); // apparent longitude (nutation + aberration)
    // 22.2 mean obliquity + 25.8 correction for apparent position
    const e =
        rad * (23.439291 - t * (0.0130042 + t * (0.00000016 - t * 0.000000504)))
        + rad * 0.00256 * cos(Om);

    return {
        ra: atan(cos(e) * sin(L), cos(L)), // 25.6
        dec: asin(sin(e) * sin(L)), // 25.7
        lon: L,
    };
}

// sun times configuration (angle, morning name, evening name)
const times = [
    [-0.833, "sunrise", "sunset"],
    [-0.3, "sunriseEnd", "sunsetStart"],
    [-6, "dawn", "dusk"],
    [-12, "nauticalDawn", "nauticalDusk"],
    [-18, "nightEnd", "night"],
    [6, "goldenHourEnd", "goldenHour"],
];

// calculations for sun times — Meeus ch.15 (rising, transit, setting), solving the Sun's
// local hour angle directly off the same apparent coordinates (sunCoords) and sidereal time
// used by getPosition. Day offsets d are in UT days since J2000; the position series run on TT.

const J0 = 0.0009;

function observerAngle(height) {
    return (-2.076 * sqrt(height)) / 60;
}

// wrap an angle to (-PI, PI]
function wrapPi(a) {
    return a - 2 * PI * round(a / (2 * PI));
}

// refines a transit time so the Sun's local hour angle is zero (Meeus 15.2; dH/dd ~= 2*PI/day,
// the sidereal excess and the Sun's own motion cancelling to one solar day).
function solarTransit(dt, lw) {
    for (let i = 0; i < 3; i++) {
        const H = wrapPi(siderealTime(dt, lw) - sunCoords(toDaysTT(dt)).ra);
        dt -= H / (2 * PI);
    }
    return dt;
}

// time the Sun reaches altitude h0 within the half day [a, b] between transit and nadir, given the
// sine of its altitude at both ends; NaN if it doesn't cross h0 there (altitude is monotonic over the
// half day, so a sign change means exactly one crossing). Seeds from the hour angle at transit
// declination, then Newton on sin(h) kept inside a shrinking bracket, bisecting whenever a step leaves
// it or fails to halve the previous step (as in rtsafe) — on near-grazing days the slope is tiny, so
// plain Newton steps land days away or ping-pong inside the bracket, barely shrinking it.
function getSetJ(h0, a, b, sa, sb, dt, lw, phi, decT) {
    const s0 = sin(h0);
    const rising = sa < sb;
    if (!((sa - s0) * (sb - s0) <= 0)) return NaN; // stays above / below h0 all half day, or NaN input

    const cosH0 = (s0 - sin(phi) * sin(decT)) / (cos(phi) * cos(decT));
    const H0 = cosH0 <= -1 ? PI : cosH0 >= 1 ? 0 : acos(cosH0);
    let d = dt + (rising ? -H0 : H0) / (2 * PI);
    let dx = b - a;

    for (;;) {
        const c = sunCoords(toDaysTT(d));
        const H = siderealTime(d, lw) - c.ra;
        const k = cos(phi) * cos(c.dec);
        const f = sin(phi) * sin(c.dec) + k * cos(H) - s0;
        if (f < 0 === rising) a = d;
        else b = d;

        const step = f / (2 * PI * k * sin(H));
        if (d + step > a && d + step < b && abs(step) <= abs(dx) / 2) {
            dx = step;
            d += step;
            if (abs(step) < 1e-5) return d; // ~1 s step, so quadratic convergence leaves ~µs error
        } else {
            dx = (b - a) / 2;
            d = a + dx;
            if (b - a < 1e-8) return d;
        }
    }
}

// solar transit (days since J2000) anchoring the day shared by getTimes and getMoonTimes: the one
// nearest the instant (the solar day containing it), or nearest civil noon when an offset is given
function solarDayTransit(date, lw, utcOffset) {
    const anchor = date.valueOf();
    const lon = J0 + lw / (2 * PI);
    return solarTransit(round(toDays(anchor) - lon) + lon, lw);
}

// calculates sun times for a given date, latitude/longitude, and, optionally, the observer height
// (in meters) relative to the horizon and the UTC offset (in minutes) of the observer's time zone

function getTimes(date, lat, lng, height = 0, utcOffset) {
    const lw = rad * -lng;
    const phi = rad * lat;
    const dh = observerAngle(height);
    const dt = solarDayTransit(date, lw);
    const dec = sunCoords(toDaysTT(dt)).dec; // declination at transit, shared by every rise/set solve

    // sine of the Sun's altitude at transit and at the nadirs either side (H = 0 and π), bracketing
    // every rise and set; the nadirs use their own declination, which matters on regime-boundary days
    const sNoon = cos(phi - dec);
    const sNadir1 = -cos(phi + sunCoords(toDaysTT(dt - 0.5)).dec);
    const sNadir2 = -cos(phi + sunCoords(toDaysTT(dt + 0.5)).dec);

    // the window is the solar day [dt - 0.5, dt + 0.5), or with an offset the civil day, which is just as
    // long but shifted by up to half a day: it then also takes in the evening of the previous solar day
    // or the morning of the next one, where events cut off from this solar day are looked up instead
    const start = dt - 0.5;
    const end = start + 1;
    const prev = start < dt - 0.5;
    const next = end > dt + 0.5;
    const dt2 = prev
        ? solarTransit(dt - 1, lw)
        : next
          ? solarTransit(dt + 1, lw)
          : dt;
    const dec2 = dt2 === dt ? dec : sunCoords(toDaysTT(dt2)).dec;
    const sNoon2 = cos(phi - dec2);

    // solar days run up to ~30 s longer than 24 h, so a civil day can miss a nadir by seconds; keep
    // this solar day's one then
    const result = {
        solarNoon: fromJulian(dt + J2000),
        nadir: fromJulian((next && dt2 - 0.5 < end ? dt2 : dt) - 0.5 + J2000),
    };

    for (const [angle, riseName, setName] of times) {
        const h0 = (angle + dh) * rad;
        let jrise = getSetJ(h0, dt - 0.5, dt, sNadir1, sNoon, dt, lw, phi, dec);
        let jset = getSetJ(h0, dt, dt + 0.5, sNoon, sNadir2, dt, lw, phi, dec);
        if (next && !(jrise >= start))
            jrise = getSetJ(
                h0,
                dt + 0.5,
                dt2,
                sNadir2,
                sNoon2,
                dt2,
                lw,
                phi,
                dec2,
            );
        if (prev && !(jset < end))
            jset = getSetJ(
                h0,
                dt2,
                dt - 0.5,
                sNoon2,
                sNadir1,
                dt2,
                lw,
                phi,
                dec2,
            );

        // NaN (the Sun never reaches this altitude) or outside the window: report null, not Invalid Date
        result[riseName] =
            jrise >= start && jrise < end ? fromJulian(jrise + J2000) : null;
        result[setName] =
            jset >= start && jset < end ? fromJulian(jset + J2000) : null;
    }

    // polar day/night: when the Sun never crosses the standard rise/set altitude, flag which side it
    // stays on by comparing its altitude at solar noon (its daily maximum) against that threshold.
    if (result.sunrise === null && result.sunset === null) {
        const noonAlt = altitude(0, phi, dec);
        const riseSetAlt = (times[0][0] + dh) * rad;
        result.alwaysUp = noonAlt > riseSetAlt;
        result.alwaysDown = noonAlt <= riseSetAlt;
    }

    return result;
}

const TWILIGHTS_LEVELS = {
    Half: { sunrise: "sunrise", sunset: "sunset" },
    Below: { sunrise: "sunriseEnd", sunset: "sunsetStart" },
    Civil: { sunrise: "dawn", sunset: "dusk" },
    Nautical: { sunrise: "nauticalDawn", sunset: "nauticalDusk" },
};
const _MILLISECONDS_PER_SECOND$1 = 1e3;
const _SECONDS_PER_MINUTE = 60;
const _MINUTES_PER_HOUR = 60;
const _HOURS_PER_DAY = 24;
const _MILLISECONDS_PER_DAY$1 =
    _MILLISECONDS_PER_SECOND$1
    * _SECONDS_PER_MINUTE
    * _MINUTES_PER_HOUR
    * _HOURS_PER_DAY;
/**
 * @param time - Unix timestamp in decimal or integer days.
 * @returns Unix timestamps in seconds (s), `null` when the event doesn't happen on that day (polar day/night).
 */
function _compute_day_twilights(time, location, level) {
    const date = new Date(time * _MILLISECONDS_PER_DAY$1);
    const { latitude, longitude } = location;
    const {
        [TWILIGHTS_LEVELS[level].sunrise]: sunrise,
        [TWILIGHTS_LEVELS[level].sunset]: sunset,
    } = getTimes(date, latitude, longitude);
    return {
        sunrise:
            sunrise
            && Math.round(sunrise.getTime() / _MILLISECONDS_PER_SECOND$1),
        sunset:
            sunset && Math.round(sunset.getTime() / _MILLISECONDS_PER_SECOND$1),
    };
}
const _SECONDS_PER_DAY =
    _SECONDS_PER_MINUTE * _MINUTES_PER_HOUR * _HOURS_PER_DAY;
const _DAYS_PER_YEAR = 365;
/**
 * Days without events (polar day/night) are skipped by stepping one day
 * forward until both times are found.
 *
 * A twilight happening exactly at `time` is considered over.
 *
 * @param time - Unix timestamp in seconds (s).
 * @returns Unix timestamps in seconds (s), `null` if no twilight is found within one year.
 */
function compute_next_twilights(time, location, level) {
    const time_in_days = time / _SECONDS_PER_DAY;
    let sunrise = null,
        sunset = null;
    for (let day = 0; day < _DAYS_PER_YEAR; day++) {
        const computed = _compute_day_twilights(
            time_in_days + day,
            location,
            level,
        );
        if (
            sunrise === null
            && computed.sunrise !== null
            && computed.sunrise > time
        )
            sunrise = computed.sunrise;
        if (
            sunset === null
            && computed.sunset !== null
            && computed.sunset > time
        )
            sunset = computed.sunset;
        if (!(sunrise === null && sunset === null) && sunrise === sunset)
            ((sunrise = null), (sunset = null));
        if (sunrise !== null && sunset !== null) return { sunrise, sunset };
    }
    return null;
}

const _MILLISECONDS_PER_DAY = 1e3 * 60 * 60 * 24;
/** @returns The date of the day after the given one. */
function _get_next_day(date) {
    const date_ = new Date(
        Date.UTC(date.year, date.month - 1, date.day) + _MILLISECONDS_PER_DAY,
    );
    return {
        year: date_.getUTCFullYear(),
        month: date_.getUTCMonth() + 1,
        day: date_.getUTCDate(),
    };
}
/**
 * The next occurrence of a clock time (time of day), strictly after a given instant, in a given timezone.
 * @param time_of_day - The clock time for which to find the next occurrence.
 * @param unix_time - The reference Unix timestamp in seconds (s) after which to find the next occurrence.
 * @param timezone - IANA.
 * @returns Unix timestamp in seconds (s), `null` if the timezone is unknown.
 */
function get_next_time_of_day_occurrence_in_unix(
    time_of_day,
    unix_time,
    timezone,
) {
    const local_datetime = convert_unix_to_local_datetime(unix_time, timezone);
    if (local_datetime === null) return null;
    const { date } = local_datetime;
    const same_day_occurrence = convert_local_datetime_to_unix(
        { date, time: time_of_day },
        timezone,
    );
    if (same_day_occurrence === null || same_day_occurrence > unix_time)
        return same_day_occurrence;
    const next_day_occurrence = convert_local_datetime_to_unix(
        { date: _get_next_day(date), time: time_of_day },
        timezone,
    );
    return next_day_occurrence;
}

// automatically generated
/**
 * `latitude` in 3-decimal degrees North (°N)
 *
 * `longitude` in 3-decimal degrees East (°E)
 *
 * @type {Record<string, [latitude: number, longitude: number]>}
 */
const database = {
    "Africa/Abidjan": [5.317, -4.033],
    "Africa/Accra": [5.55, -0.217],
    "Africa/Addis_Ababa": [9.033, 38.7],
    "Africa/Algiers": [36.783, 3.05],
    "Africa/Asmara": [15.333, 38.883],
    "Africa/Bamako": [12.65, -8],
    "Africa/Bangui": [4.367, 18.583],
    "Africa/Banjul": [13.467, -16.65],
    "Africa/Bissau": [11.85, -15.583],
    "Africa/Blantyre": [-15.783, 35.0],
    "Africa/Brazzaville": [-4.267, 15.283],
    "Africa/Bujumbura": [-3.383, 29.367],
    "Africa/Cairo": [30.05, 31.25],
    "Africa/Casablanca": [33.65, -7.583],
    "Africa/Ceuta": [35.883, -5.317],
    "Africa/Conakry": [9.517, -13.717],
    "Africa/Dakar": [14.667, -17.433],
    "Africa/Dar_es_Salaam": [-6.8, 39.283],
    "Africa/Djibouti": [11.6, 43.15],
    "Africa/Douala": [4.05, 9.7],
    "Africa/El_Aaiun": [27.15, -13.2],
    "Africa/Freetown": [8.5, -13.25],
    "Africa/Gaborone": [-24.65, 25.917],
    "Africa/Harare": [-17.833, 31.05],
    "Africa/Johannesburg": [-26.25, 28.0],
    "Africa/Juba": [4.85, 31.617],
    "Africa/Kampala": [0.317, 32.417],
    "Africa/Khartoum": [15.6, 32.533],
    "Africa/Kigali": [-1.95, 30.067],
    "Africa/Kinshasa": [-4.3, 15.3],
    "Africa/Lagos": [6.45, 3.4],
    "Africa/Libreville": [0.383, 9.45],
    "Africa/Lome": [6.133, 1.217],
    "Africa/Luanda": [-8.8, 13.233],
    "Africa/Lubumbashi": [-11.667, 27.467],
    "Africa/Lusaka": [-15.417, 28.283],
    "Africa/Malabo": [3.75, 8.783],
    "Africa/Maputo": [-25.967, 32.583],
    "Africa/Maseru": [-29.467, 27.5],
    "Africa/Mbabane": [-26.3, 31.1],
    "Africa/Mogadishu": [2.067, 45.367],
    "Africa/Monrovia": [6.3, -10.783],
    "Africa/Nairobi": [-1.283, 36.817],
    "Africa/Ndjamena": [12.117, 15.05],
    "Africa/Niamey": [13.517, 2.117],
    "Africa/Nouakchott": [18.1, -15.95],
    "Africa/Ouagadougou": [12.367, -1.517],
    "Africa/Porto-Novo": [6.483, 2.617],
    "Africa/Sao_Tome": [0.333, 6.733],
    "Africa/Tripoli": [32.9, 13.183],
    "Africa/Tunis": [36.8, 10.183],
    "Africa/Windhoek": [-22.567, 17.1],
    "America/Adak": [51.88, -176.658],
    "America/Anchorage": [61.218, -149.9],
    "America/Anguilla": [18.2, -63.067],
    "America/Antigua": [17.05, -61.8],
    "America/Araguaina": [-7.2, -48.2],
    "America/Argentina/Buenos_Aires": [-34.6, -58.45],
    "America/Argentina/Catamarca": [-28.467, -65.783],
    "America/Argentina/Cordoba": [-31.4, -64.183],
    "America/Argentina/Jujuy": [-24.183, -65.3],
    "America/Argentina/La_Rioja": [-29.433, -66.85],
    "America/Argentina/Mendoza": [-32.883, -68.817],
    "America/Argentina/Rio_Gallegos": [-51.633, -69.217],
    "America/Argentina/Salta": [-24.783, -65.417],
    "America/Argentina/San_Juan": [-31.533, -68.517],
    "America/Argentina/San_Luis": [-33.317, -66.35],
    "America/Argentina/Tucuman": [-26.817, -65.217],
    "America/Argentina/Ushuaia": [-54.8, -68.3],
    "America/Aruba": [12.5, -69.967],
    "America/Asuncion": [-25.267, -57.667],
    "America/Atikokan": [48.759, -91.622],
    "America/Bahia": [-12.983, -38.517],
    "America/Bahia_Banderas": [20.8, -105.25],
    "America/Barbados": [13.1, -59.617],
    "America/Belem": [-1.45, -48.483],
    "America/Belize": [17.5, -88.2],
    "America/Blanc-Sablon": [51.417, -57.117],
    "America/Boa_Vista": [2.817, -60.667],
    "America/Bogota": [4.6, -74.083],
    "America/Boise": [43.614, -116.203],
    "America/Cambridge_Bay": [69.114, -105.053],
    "America/Campo_Grande": [-20.45, -54.617],
    "America/Cancun": [21.083, -86.767],
    "America/Caracas": [10.5, -66.933],
    "America/Cayenne": [4.933, -52.333],
    "America/Cayman": [19.3, -81.383],
    "America/Chicago": [41.85, -87.65],
    "America/Chihuahua": [28.633, -106.083],
    "America/Ciudad_Juarez": [31.733, -106.483],
    "America/Costa_Rica": [9.933, -84.083],
    "America/Coyhaique": [-45.567, -72.067],
    "America/Creston": [49.1, -116.517],
    "America/Cuiaba": [-15.583, -56.083],
    "America/Curacao": [12.183, -69],
    "America/Danmarkshavn": [76.767, -18.667],
    "America/Dawson": [64.067, -139.417],
    "America/Dawson_Creek": [55.767, -120.233],
    "America/Denver": [39.739, -104.984],
    "America/Detroit": [42.331, -83.046],
    "America/Dominica": [15.3, -61.4],
    "America/Edmonton": [53.55, -113.467],
    "America/Eirunepe": [-6.667, -69.867],
    "America/El_Salvador": [13.7, -89.2],
    "America/Fort_Nelson": [58.8, -122.7],
    "America/Fortaleza": [-3.717, -38.5],
    "America/Glace_Bay": [46.2, -59.95],
    "America/Goose_Bay": [53.333, -60.417],
    "America/Grand_Turk": [21.467, -71.133],
    "America/Grenada": [12.05, -61.75],
    "America/Guadeloupe": [16.233, -61.533],
    "America/Guatemala": [14.633, -90.517],
    "America/Guayaquil": [-2.167, -79.833],
    "America/Guyana": [6.8, -58.167],
    "America/Halifax": [44.65, -63.6],
    "America/Havana": [23.133, -82.367],
    "America/Hermosillo": [29.067, -110.967],
    "America/Indiana/Indianapolis": [39.768, -86.158],
    "America/Indiana/Knox": [41.296, -86.625],
    "America/Indiana/Marengo": [38.376, -86.345],
    "America/Indiana/Petersburg": [38.492, -87.279],
    "America/Indiana/Tell_City": [37.953, -86.761],
    "America/Indiana/Vevay": [38.748, -85.067],
    "America/Indiana/Vincennes": [38.677, -87.529],
    "America/Indiana/Winamac": [41.051, -86.603],
    "America/Inuvik": [68.35, -133.717],
    "America/Iqaluit": [63.733, -68.467],
    "America/Jamaica": [17.968, -76.793],
    "America/Juneau": [58.302, -134.42],
    "America/Kentucky/Louisville": [38.254, -85.759],
    "America/Kentucky/Monticello": [36.83, -84.849],
    "America/Kralendijk": [12.151, -68.277],
    "America/La_Paz": [-16.5, -68.15],
    "America/Lima": [-12.05, -77.05],
    "America/Los_Angeles": [34.052, -118.243],
    "America/Lower_Princes": [18.051, -63.047],
    "America/Maceio": [-9.667, -35.717],
    "America/Managua": [12.15, -86.283],
    "America/Manaus": [-3.133, -60.017],
    "America/Marigot": [18.067, -63.083],
    "America/Martinique": [14.6, -61.083],
    "America/Matamoros": [25.833, -97.5],
    "America/Mazatlan": [23.217, -106.417],
    "America/Menominee": [45.108, -87.614],
    "America/Merida": [20.967, -89.617],
    "America/Metlakatla": [55.127, -131.576],
    "America/Mexico_City": [19.4, -99.15],
    "America/Miquelon": [47.05, -56.333],
    "America/Moncton": [46.1, -64.783],
    "America/Monterrey": [25.667, -100.317],
    "America/Montevideo": [-34.909, -56.212],
    "America/Montserrat": [16.717, -62.217],
    "America/Nassau": [25.083, -77.35],
    "America/New_York": [40.714, -74.006],
    "America/Nome": [64.501, -165.406],
    "America/Noronha": [-3.85, -32.417],
    "America/North_Dakota/Beulah": [47.264, -101.778],
    "America/North_Dakota/Center": [47.116, -101.299],
    "America/North_Dakota/New_Salem": [46.845, -101.411],
    "America/Nuuk": [64.183, -51.733],
    "America/Ojinaga": [29.567, -104.417],
    "America/Panama": [8.967, -79.533],
    "America/Paramaribo": [5.833, -55.167],
    "America/Phoenix": [33.448, -112.073],
    "America/Port-au-Prince": [18.533, -72.333],
    "America/Port_of_Spain": [10.65, -61.517],
    "America/Porto_Velho": [-8.767, -63.9],
    "America/Puerto_Rico": [18.468, -66.106],
    "America/Punta_Arenas": [-53.15, -70.917],
    "America/Rankin_Inlet": [62.817, -92.083],
    "America/Recife": [-8.05, -34.9],
    "America/Regina": [50.4, -104.65],
    "America/Resolute": [74.696, -94.829],
    "America/Rio_Branco": [-9.967, -67.8],
    "America/Santarem": [-2.433, -54.867],
    "America/Santiago": [-33.45, -70.667],
    "America/Santo_Domingo": [18.467, -69.9],
    "America/Sao_Paulo": [-23.533, -46.617],
    "America/Scoresbysund": [70.483, -21.967],
    "America/Sitka": [57.176, -135.302],
    "America/St_Barthelemy": [17.883, -62.85],
    "America/St_Johns": [47.567, -52.717],
    "America/St_Kitts": [17.3, -62.717],
    "America/St_Lucia": [14.017, -61],
    "America/St_Thomas": [18.35, -64.933],
    "America/St_Vincent": [13.15, -61.233],
    "America/Swift_Current": [50.283, -107.833],
    "America/Tegucigalpa": [14.1, -87.217],
    "America/Thule": [76.567, -68.783],
    "America/Tijuana": [32.533, -117.017],
    "America/Toronto": [43.65, -79.383],
    "America/Tortola": [18.45, -64.617],
    "America/Vancouver": [49.267, -123.117],
    "America/Whitehorse": [60.717, -135.05],
    "America/Winnipeg": [49.883, -97.15],
    "America/Yakutat": [59.547, -139.727],
    "Antarctica/Casey": [-66.283, 110.517],
    "Antarctica/Davis": [-68.583, 77.967],
    "Antarctica/DumontDUrville": [-66.667, 140.017],
    "Antarctica/Macquarie": [-54.5, 158.95],
    "Antarctica/Mawson": [-67.6, 62.883],
    "Antarctica/McMurdo": [-77.833, 166.6],
    "Antarctica/Palmer": [-64.8, -64.1],
    "Antarctica/Rothera": [-67.567, -68.133],
    "Antarctica/Syowa": [-69.006, 39.59],
    "Antarctica/Troll": [-72.011, 2.535],
    "Antarctica/Vostok": [-78.4, 106.9],
    "Arctic/Longyearbyen": [78.0, 16.0],
    "Asia/Aden": [12.75, 45.2],
    "Asia/Almaty": [43.25, 76.95],
    "Asia/Amman": [31.95, 35.933],
    "Asia/Anadyr": [64.75, 177.483],
    "Asia/Aqtau": [44.517, 50.267],
    "Asia/Aqtobe": [50.283, 57.167],
    "Asia/Ashgabat": [37.95, 58.383],
    "Asia/Atyrau": [47.117, 51.933],
    "Asia/Baghdad": [33.35, 44.417],
    "Asia/Bahrain": [26.383, 50.583],
    "Asia/Baku": [40.383, 49.85],
    "Asia/Bangkok": [13.75, 100.517],
    "Asia/Barnaul": [53.367, 83.75],
    "Asia/Beirut": [33.883, 35.5],
    "Asia/Bishkek": [42.9, 74.6],
    "Asia/Brunei": [4.933, 114.917],
    "Asia/Chita": [52.05, 113.467],
    "Asia/Colombo": [6.933, 79.85],
    "Asia/Damascus": [33.5, 36.3],
    "Asia/Dhaka": [23.717, 90.417],
    "Asia/Dili": [-8.55, 125.583],
    "Asia/Dubai": [25.3, 55.3],
    "Asia/Dushanbe": [38.583, 68.8],
    "Asia/Famagusta": [35.117, 33.95],
    "Asia/Gaza": [31.5, 34.467],
    "Asia/Hebron": [31.533, 35.095],
    "Asia/Ho_Chi_Minh": [10.75, 106.667],
    "Asia/Hong_Kong": [22.283, 114.15],
    "Asia/Hovd": [48.017, 91.65],
    "Asia/Irkutsk": [52.267, 104.333],
    "Asia/Jakarta": [-6.167, 106.8],
    "Asia/Jayapura": [-2.533, 140.7],
    "Asia/Jerusalem": [31.781, 35.224],
    "Asia/Kabul": [34.517, 69.2],
    "Asia/Kamchatka": [53.017, 158.65],
    "Asia/Karachi": [24.867, 67.05],
    "Asia/Kathmandu": [27.717, 85.317],
    "Asia/Khandyga": [62.656, 135.554],
    "Asia/Kolkata": [22.533, 88.367],
    "Asia/Krasnoyarsk": [56.017, 92.833],
    "Asia/Kuala_Lumpur": [3.167, 101.7],
    "Asia/Kuching": [1.55, 110.333],
    "Asia/Kuwait": [29.333, 47.983],
    "Asia/Macau": [22.197, 113.542],
    "Asia/Magadan": [59.567, 150.8],
    "Asia/Makassar": [-5.117, 119.4],
    "Asia/Manila": [14.587, 120.968],
    "Asia/Muscat": [23.6, 58.583],
    "Asia/Nicosia": [35.167, 33.367],
    "Asia/Novokuznetsk": [53.75, 87.117],
    "Asia/Novosibirsk": [55.033, 82.917],
    "Asia/Omsk": [55.0, 73.4],
    "Asia/Oral": [51.217, 51.35],
    "Asia/Phnom_Penh": [11.55, 104.917],
    "Asia/Pontianak": [-0.033, 109.333],
    "Asia/Pyongyang": [39.017, 125.75],
    "Asia/Qatar": [25.283, 51.533],
    "Asia/Qostanay": [53.2, 63.617],
    "Asia/Qyzylorda": [44.8, 65.467],
    "Asia/Riyadh": [24.633, 46.717],
    "Asia/Sakhalin": [46.967, 142.7],
    "Asia/Samarkand": [39.667, 66.8],
    "Asia/Seoul": [37.55, 126.967],
    "Asia/Shanghai": [31.233, 121.467],
    "Asia/Singapore": [1.283, 103.85],
    "Asia/Srednekolymsk": [67.467, 153.717],
    "Asia/Taipei": [25.05, 121.5],
    "Asia/Tashkent": [41.333, 69.3],
    "Asia/Tbilisi": [41.717, 44.817],
    "Asia/Tehran": [35.667, 51.433],
    "Asia/Thimphu": [27.467, 89.65],
    "Asia/Tokyo": [35.654, 139.745],
    "Asia/Tomsk": [56.5, 84.967],
    "Asia/Ulaanbaatar": [47.917, 106.883],
    "Asia/Urumqi": [43.8, 87.583],
    "Asia/Ust-Nera": [64.56, 143.227],
    "Asia/Vientiane": [17.967, 102.6],
    "Asia/Vladivostok": [43.167, 131.933],
    "Asia/Yakutsk": [62.0, 129.667],
    "Asia/Yangon": [16.783, 96.167],
    "Asia/Yekaterinburg": [56.85, 60.6],
    "Asia/Yerevan": [40.183, 44.5],
    "Atlantic/Azores": [37.733, -25.667],
    "Atlantic/Bermuda": [32.283, -64.767],
    "Atlantic/Canary": [28.1, -15.4],
    "Atlantic/Cape_Verde": [14.917, -23.517],
    "Atlantic/Faroe": [62.017, -6.767],
    "Atlantic/Madeira": [32.633, -16.9],
    "Atlantic/Reykjavik": [64.15, -21.85],
    "Atlantic/South_Georgia": [-54.267, -36.533],
    "Atlantic/St_Helena": [-15.917, -5.7],
    "Atlantic/Stanley": [-51.7, -57.85],
    "Australia/Adelaide": [-34.917, 138.583],
    "Australia/Brisbane": [-27.467, 153.033],
    "Australia/Broken_Hill": [-31.95, 141.45],
    "Australia/Darwin": [-12.467, 130.833],
    "Australia/Eucla": [-31.717, 128.867],
    "Australia/Hobart": [-42.883, 147.317],
    "Australia/Lindeman": [-20.267, 149.0],
    "Australia/Lord_Howe": [-31.55, 159.083],
    "Australia/Melbourne": [-37.817, 144.967],
    "Australia/Perth": [-31.95, 115.85],
    "Australia/Sydney": [-33.867, 151.217],
    "Europe/Amsterdam": [52.367, 4.9],
    "Europe/Andorra": [42.5, 1.517],
    "Europe/Astrakhan": [46.35, 48.05],
    "Europe/Athens": [37.967, 23.717],
    "Europe/Belgrade": [44.833, 20.5],
    "Europe/Berlin": [52.5, 13.367],
    "Europe/Bratislava": [48.15, 17.117],
    "Europe/Brussels": [50.833, 4.333],
    "Europe/Bucharest": [44.433, 26.1],
    "Europe/Budapest": [47.5, 19.083],
    "Europe/Busingen": [47.7, 8.683],
    "Europe/Chisinau": [47.0, 28.833],
    "Europe/Copenhagen": [55.667, 12.583],
    "Europe/Dublin": [53.333, -6.25],
    "Europe/Gibraltar": [36.133, -5.35],
    "Europe/Guernsey": [49.455, -2.536],
    "Europe/Helsinki": [60.167, 24.967],
    "Europe/Isle_of_Man": [54.15, -4.467],
    "Europe/Istanbul": [41.017, 28.967],
    "Europe/Jersey": [49.184, -2.107],
    "Europe/Kaliningrad": [54.717, 20.5],
    "Europe/Kirov": [58.6, 49.65],
    "Europe/Kyiv": [50.433, 30.517],
    "Europe/Lisbon": [38.717, -9.133],
    "Europe/Ljubljana": [46.05, 14.517],
    "Europe/London": [51.508, -0.125],
    "Europe/Luxembourg": [49.6, 6.15],
    "Europe/Madrid": [40.4, -3.683],
    "Europe/Malta": [35.9, 14.517],
    "Europe/Mariehamn": [60.1, 19.95],
    "Europe/Minsk": [53.9, 27.567],
    "Europe/Monaco": [43.7, 7.383],
    "Europe/Moscow": [55.756, 37.618],
    "Europe/Oslo": [59.917, 10.75],
    "Europe/Paris": [48.867, 2.333],
    "Europe/Podgorica": [42.433, 19.267],
    "Europe/Prague": [50.083, 14.433],
    "Europe/Riga": [56.95, 24.1],
    "Europe/Rome": [41.9, 12.483],
    "Europe/Samara": [53.2, 50.15],
    "Europe/San_Marino": [43.917, 12.467],
    "Europe/Sarajevo": [43.867, 18.417],
    "Europe/Saratov": [51.567, 46.033],
    "Europe/Simferopol": [44.95, 34.1],
    "Europe/Skopje": [41.983, 21.433],
    "Europe/Sofia": [42.683, 23.317],
    "Europe/Stockholm": [59.333, 18.05],
    "Europe/Tallinn": [59.417, 24.75],
    "Europe/Tirane": [41.333, 19.833],
    "Europe/Ulyanovsk": [54.333, 48.4],
    "Europe/Vaduz": [47.15, 9.517],
    "Europe/Vatican": [41.902, 12.453],
    "Europe/Vienna": [48.217, 16.333],
    "Europe/Vilnius": [54.683, 25.317],
    "Europe/Volgograd": [48.733, 44.417],
    "Europe/Warsaw": [52.25, 21.0],
    "Europe/Zagreb": [45.8, 15.967],
    "Europe/Zurich": [47.383, 8.533],
    "Indian/Antananarivo": [-18.917, 47.517],
    "Indian/Chagos": [-7.333, 72.417],
    "Indian/Christmas": [-10.417, 105.717],
    "Indian/Cocos": [-12.167, 96.917],
    "Indian/Comoro": [-11.683, 43.267],
    "Indian/Kerguelen": [-49.353, 70.218],
    "Indian/Mahe": [-4.667, 55.467],
    "Indian/Maldives": [4.167, 73.5],
    "Indian/Mauritius": [-20.167, 57.5],
    "Indian/Mayotte": [-12.783, 45.233],
    "Indian/Reunion": [-20.867, 55.467],
    "Pacific/Apia": [-13.833, -171.733],
    "Pacific/Auckland": [-36.867, 174.767],
    "Pacific/Bougainville": [-6.217, 155.567],
    "Pacific/Chatham": [-43.95, -176.55],
    "Pacific/Chuuk": [7.417, 151.783],
    "Pacific/Easter": [-27.15, -109.433],
    "Pacific/Efate": [-17.667, 168.417],
    "Pacific/Fakaofo": [-9.367, -171.233],
    "Pacific/Fiji": [-18.133, 178.417],
    "Pacific/Funafuti": [-8.517, 179.217],
    "Pacific/Galapagos": [-0.9, -89.6],
    "Pacific/Gambier": [-23.133, -134.95],
    "Pacific/Guadalcanal": [-9.533, 160.2],
    "Pacific/Guam": [13.467, 144.75],
    "Pacific/Honolulu": [21.307, -157.858],
    "Pacific/Kanton": [-2.783, -171.717],
    "Pacific/Kiritimati": [1.867, -157.333],
    "Pacific/Kosrae": [5.317, 162.983],
    "Pacific/Kwajalein": [9.083, 167.333],
    "Pacific/Majuro": [7.15, 171.2],
    "Pacific/Marquesas": [-9, -139.5],
    "Pacific/Midway": [28.217, -177.367],
    "Pacific/Nauru": [-0.517, 166.917],
    "Pacific/Niue": [-19.017, -169.917],
    "Pacific/Norfolk": [-29.05, 167.967],
    "Pacific/Noumea": [-22.267, 166.45],
    "Pacific/Pago_Pago": [-14.267, -170.7],
    "Pacific/Palau": [7.333, 134.483],
    "Pacific/Pitcairn": [-25.067, -130.083],
    "Pacific/Pohnpei": [6.967, 158.217],
    "Pacific/Port_Moresby": [-9.5, 147.167],
    "Pacific/Rarotonga": [-21.233, -159.767],
    "Pacific/Saipan": [15.2, 145.75],
    "Pacific/Tahiti": [-17.533, -149.567],
    "Pacific/Tarawa": [1.417, 173.0],
    "Pacific/Tongatapu": [-21.133, -175.2],
    "Pacific/Wake": [19.283, 166.617],
    "Pacific/Wallis": [-13.3, -176.167],
};

/**
 * @param timezone - IANA canonical zone, as listed in the system's `zone.tab` (aliases such as `UTC` are not).
 * @returns `null` if the timezone is empty or not found in the database.
 */
function find_location(timezone) {
    const entry = database[timezone];
    if (entry === undefined) return null;
    const [latitude, longitude] = entry;
    return { latitude, longitude };
}

class Daylight_computer {
    inputs;
    /** @param inputs - Also controllable via `this.inputs` afterwards */
    constructor(inputs) {
        this.inputs = inputs;
    }
    /** `null` if the timezone has no known location */
    get auto_location() {
        return find_location(this.inputs.timezone);
    }
    /** `null` if neither set manually nor known from the timezone */
    get location() {
        return this.inputs.manual_location ?? this.auto_location;
    }
    /** `null` if it cannot be computed */
    get location_twilights() {
        if (this.location === null) return null;
        return compute_next_twilights(
            this.inputs.time,
            this.location,
            this.inputs.auto_twilights_level,
        );
    }
    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get sunrise() {
        const { manual_sunrise, time, timezone } = this.inputs;
        return manual_sunrise === null
            ? (this.location_twilights?.sunrise ?? null)
            : get_next_time_of_day_occurrence_in_unix(
                  manual_sunrise,
                  time,
                  timezone,
              );
    }
    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get sunset() {
        const { manual_sunset, time, timezone } = this.inputs;
        return manual_sunset === null
            ? (this.location_twilights?.sunset ?? null)
            : get_next_time_of_day_occurrence_in_unix(
                  manual_sunset,
                  time,
                  timezone,
              );
    }
    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get next_twilight() {
        if (this.sunrise === null || this.sunset === null) return null;
        return Math.min(this.sunrise, this.sunset);
    }
    /** `false` if sunrise and sunset are equal, `null` if it cannot be computed */
    get is_night() {
        if (this.sunrise === null || this.sunset === null) return null;
        return this.sunrise < this.sunset;
    }
    /** Why the computation failed, `null` if successful */
    get failure() {
        if (
            this.inputs.manual_sunrise === null
            || this.inputs.manual_sunset === null
        ) {
            if (this.location === null) return "unknown_location";
            if (this.location_twilights === null) return "no_twilights";
        }
        if (this.inputs.manual_sunrise !== null) {
            if (this.sunrise === null) return "unknown_timezone";
        }
        if (this.inputs.manual_sunset !== null) {
            if (this.sunset === null) return "unknown_timezone";
        }
        return null;
    }
}

/** The wall time as a MobX observable, to be refreshed by `tick`. */
class Mobx_clock {
    static _get_wall_time() {
        return Math.floor(get());
    }
    _time = observable.box(Mobx_clock._get_wall_time());
    /** Unix timestamp in integer seconds (s), as of the last refresh */
    time = computed(() => this._time.get());
    tick() {
        runInAction(() => void this._time.set(Mobx_clock._get_wall_time()));
    }
}

/**
 * Calls `start` each time `condition` becomes true, and the disposer it returned each time `condition` becomes false.
 * @param condition - Checked immediately.
 * @param start - Starts what to run while `condition` is true, returns its disposer.
 * @returns Disposer, also stopping what runs.
 */
function run_while(condition, start) {
    let stop = null;
    const dispose_reaction = reaction(
        () => condition.get(),
        is_true => {
            stop?.();
            stop = is_true ? start() : null;
        },
        { fireImmediately: true },
    );
    return () => {
        dispose_reaction();
        stop?.();
    };
}

/**
 * Sets a timeout to execute the callback after a specified delay.
 * @param callback - The function to execute.
 * @param delay - The delay in integer positive seconds (s).
 * @returns An ID to clear it if needed.
 */
function set(callback, delay) {
    return GLib$1.timeout_add_seconds(GLib$1.PRIORITY_DEFAULT, delay, () => {
        callback();
        return GLib$1.SOURCE_REMOVE;
    });
}
/**
 * Clears the timeout with the specified ID.
 * @param id - The ID of the timeout to clear.
 */
function clear(id) {
    GLib$1.source_remove(id);
}

class Single_shot_event_scheduler {
    _timeout_id = null;
    /**
     * If the event is already scheduled, it is replaced.
     * @param delay - In integer seconds (s) greater than 0.
     * @param callback - The function to be executed when the event occurs.
     */
    set(delay, callback) {
        this.unset();
        this._timeout_id = set(() => {
            this._timeout_id = null;
            callback();
        }, delay);
    }
    /** If the event is not already scheduled, nothing is done. */
    unset() {
        if (this._timeout_id === null) return;
        clear(this._timeout_id);
        this._timeout_id = null;
    }
    dispose() {
        this.unset();
    }
}

const _SCHEDULER_MIN_DELAY = 1;
/**
 * Calls `tick` at `next_tick_time` as measured by `time`, as soon as possible if already past.
 * @param time - The current wall time.
 * @param next_tick_time - The time at which to call `tick`, `null` for none.
 * @param tick - Called when `time` should reach `next_tick_time`, must refresh `time`.
 * @returns Disposer.
 */
function schedule_ticks(time, next_tick_time, tick) {
    const scheduler = new Single_shot_event_scheduler();
    const schedule = () => {
        const next_time = next_tick_time.get();
        if (next_time === null) {
            scheduler.unset();
            return;
        }
        const delay = next_time - time.get();
        scheduler.set(Math.max(_SCHEDULER_MIN_DELAY, delay), () => {
            tick();
            schedule();
        });
    };
    const dispose_reaction = autorun(schedule);
    return () => {
        dispose_reaction();
        scheduler.dispose();
    };
}

/**
 * Ticks `clock` at start, at `next_tick_time` and after each time jump.
 * @param clock - The clock to keep up to date.
 * @param next_tick_time - The next time at which `clock` must tick, `null` for none.
 * @returns Disposer.
 */
function drive_time(clock, next_tick_time) {
    // Its time is stale if it was not driven before
    clock.tick();
    const unsubscribe_wall_clock = subscribe(() => void clock.tick());
    const stop_ticks = schedule_ticks(
        clock.time,
        next_tick_time,
        () => void clock.tick(),
    );
    return () => {
        stop_ticks();
        unsubscribe_wall_clock();
    };
}

function _convert_to_local_datetime(unix_time, timezone) {
    return unix_time === null
        ? null
        : convert_unix_to_local_datetime(unix_time, timezone);
}
class App {
    _disposers = [];
    dispose() {
        while (this._disposers.length > 0) this._disposers.pop()();
    }
    _clock = new Mobx_clock();
    _daylight;
    /** `null` for auto */
    set manual_location(value) {
        this._clock.tick();
        this._daylight.inputs.manual_location = value;
    }
    _is_appearance_auto;
    set is_appearance_auto(value) {
        this._clock.tick();
        this._is_appearance_auto = value;
    }
    /** `null` outside auto, with the location set manually, or if the timezone has no known location */
    get auto_location() {
        return this._is_appearance_auto
            && this._daylight.inputs.manual_location === null
            ? this._daylight.auto_location
            : null;
    }
    set auto_twilights_level(value) {
        this._clock.tick();
        this._daylight.inputs.auto_twilights_level = value;
    }
    /** `null` for auto */
    set manual_sunrise(value) {
        this._clock.tick();
        this._daylight.inputs.manual_sunrise = value;
    }
    /** `null` for auto */
    set manual_sunset(value) {
        this._clock.tick();
        this._daylight.inputs.manual_sunset = value;
    }
    /** Local time in the system's timezone, `null` outside auto, with the sunrise set manually, or if it or the timezone is unknown */
    get auto_sunrise() {
        return this._is_appearance_auto
            && this._daylight.inputs.manual_sunrise === null
            ? _convert_to_local_datetime(
                  this._daylight.sunrise,
                  this._timezone.get(),
              )
            : null;
    }
    /** Local time in the system's timezone, `null` outside auto, with the sunset set manually, or if it or the timezone is unknown */
    get auto_sunset() {
        return this._is_appearance_auto
            && this._daylight.inputs.manual_sunset === null
            ? _convert_to_local_datetime(
                  this._daylight.sunset,
                  this._timezone.get(),
              )
            : null;
    }
    /** Local time in the system's timezone of the next twilight, `null` outside auto or if it or the timezone is unknown */
    get next_update() {
        return this._is_appearance_auto
            ? _convert_to_local_datetime(
                  this._daylight.next_twilight,
                  this._timezone.get(),
              )
            : null;
    }
    /** Why auto cannot follow the night, `null` if it can or outside auto */
    get failure() {
        if (this._is_appearance_auto) return this._daylight.failure;
        return null;
    }
    _is_appearance_dark;
    /** In auto, set to the night when auto starts and whenever the night changes */
    get is_appearance_dark() {
        return this._is_appearance_dark;
    }
    set is_appearance_dark(value) {
        this._is_appearance_dark = value;
    }
    /** Whether the appearance is the opposite of the night, `null` outside auto or if the night is unknown */
    get is_appearance_unsynced() {
        if (!this._is_appearance_auto) return null;
        const { is_night } = this._daylight;
        return is_night === null ? null : this.is_appearance_dark !== is_night;
    }
    _timezone = observable.box(get$1());
    constructor(initials) {
        this._is_appearance_dark = initials.is_appearance_dark;
        this._is_appearance_auto = initials.is_appearance_auto;
        {
            const app = this;
            this._daylight = new Daylight_computer(
                observable(
                    {
                        get time() {
                            return app._clock.time.get();
                        },
                        get timezone() {
                            return app._timezone.get();
                        },
                        manual_location: initials.manual_location,
                        auto_twilights_level: initials.auto_twilights_level,
                        manual_sunrise: initials.manual_sunrise,
                        manual_sunset: initials.manual_sunset,
                    },
                    {
                        manual_location: observableRef,
                        manual_sunrise: observableRef,
                        manual_sunset: observableRef,
                    },
                ),
            );
        }
        makeAutoObservable(this._daylight, {
            inputs: false, // Already observable
            auto_location: computedStruct,
            location: computedStruct,
            location_twilights: computedStruct,
        });
        makeAutoObservable(this, {
            _clock: false,
            _daylight: false, // Already observable
            _timezone: false, // Already observable
            _disposers: false,
            auto_sunrise: computedStruct,
            auto_sunset: computedStruct,
            next_update: computedStruct,
        });
        this._disposers.push(
            subscribe$1(
                timezone =>
                    void runInAction(() => {
                        this._clock.tick();
                        this._timezone.set(timezone);
                    }),
            ),
        );
        // In auto only, so that nothing runs for the time in manual
        this._disposers.push(
            run_while(
                computed(() => this._is_appearance_auto),
                () =>
                    drive_time(
                        this._clock,
                        computed(() => this._daylight.next_twilight),
                    ),
            ),
        );
        this._disposers.push(
            autorun(() => {
                if (!this._is_appearance_auto) return;
                const { is_night } = this._daylight;
                if (is_night === null) return;
                runInAction(() => void (this.is_appearance_dark = is_night));
            }),
        );
    }
}

const _BUNDLE_PATH = GLib$1.Uri.parse(
    import.meta.url,
    GLib$1.UriFlags.NONE,
).get_path();
const _BUNDLE_FILE_NAME = GLib$1.path_get_basename(_BUNDLE_PATH);
const _APPLET_DIR_PATH = GLib$1.path_get_dirname(_BUNDLE_PATH);
/** @returns The stack with each reference to the applet's files, which embeds the user's home path, cut down to the file name */
function shorten_applet_paths(stack) {
    return (
        stack
            // First, as the bundle's URL contains the folder path
            .replaceAll(import.meta.url, _BUNDLE_FILE_NAME)
            .replaceAll(`${_APPLET_DIR_PATH}/`, "")
    );
}

/**
 * Creates a MobX store kept in sync both ways with settings, one property per key. A value refused by the settings is logged and the property left unchanged.
 * @param settings - Not taking ownership.
 * @returns An object containing the MobX store and a dispose function to stop writing to the settings (to be called before `settings.dispose()`).
 */
function create_settings_store(settings) {
    const entries = settings.keys.map(key => [key, settings.get(key)]);
    const store = observable(
        Object.fromEntries(entries),
        Object.fromEntries(
            entries
                .filter(([_key, value]) => value instanceof Object)
                .map(([key, _value]) => [key, observableStruct]),
        ),
        { deep: false },
    );
    // A received value is not written back, as its source already has it, or a newer one by now
    let is_receiving = false;
    const disposers = settings.keys.map(key => {
        settings.subscribe(
            key,
            value =>
                void runInAction(() => {
                    // Inside the action, so that the reactions run once it is lowered
                    is_receiving = true;
                    try {
                        store[key] = value;
                    } finally {
                        is_receiving = false;
                    }
                }),
        );
        return intercept(store, key, change => {
            if (is_receiving) return change;
            try {
                settings.set(key, change.newValue);
            } catch (error) {
                exception(
                    _("Failed to change a setting"),
                    error,
                    shorten_applet_paths,
                );
                return null;
            }
            return change;
        });
    });
    return {
        store,
        dispose: () => {
            for (const dispose of disposers) dispose();
        },
    };
}

/**
 * @param {string[]} argv
 * @returns {Promise<{exit_status: number | null, stdout: string, stderr: string}>} `exit_status` is `null` if the process has not exited normally, for example if it was killed by a signal.
 * @throws {GLib.Error} If the process fails to launch or communicate.
 */
async function run(argv) {
    const process = Gio$1.Subprocess.new(
        argv,
        Gio$1.SubprocessFlags.STDOUT_PIPE | Gio$1.SubprocessFlags.STDERR_PIPE,
    );
    return new Promise(
        (resolve, reject) =>
            void process.communicate_utf8_async(null, null, (_, result) => {
                const exit_status = process.get_if_exited()
                    ? process.get_exit_status()
                    : null;
                try {
                    const [_success, stdout, stderr] =
                        process.communicate_utf8_finish(result);
                    resolve({ exit_status, stdout, stderr });
                } catch (error) {
                    reject(error);
                }
            }),
    );
}

const _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGTERM = 124;
const _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGKILL = 137;
const _MILLISECONDS_PER_SECOND = 1e3;
/**
 * Launches a command line with a timeout and reports `stderr` on non-zero exit status. The timeout expiration sends a SIGTERM, then a SIGKILL `kill_delay` seconds later if the command is still running.
 * @param timeout - In positive seconds (s), or 0 for infinite.
 * @param kill_delay - In positive seconds (s), or 0 for infinite.
 */
async function run_command(command, timeout, kill_delay) {
    const wrapped_command = [
        "timeout",
        `--kill-after=${kill_delay}s`,
        `${timeout}s`,
        "sh",
        "-c",
        command,
    ];
    const start_time = Date.now(); // milliseconds (ms)
    let result;
    try {
        result = await run(wrapped_command);
    } catch (error) {
        const message = error.message;
        return { case: "Failed to launch", message };
    }
    /** In seconds (s) */ const elapsed_time =
        (Date.now() - start_time) / _MILLISECONDS_PER_SECOND;
    const { exit_status, stdout: _stdout, stderr } = result;
    switch (exit_status) {
        case 0:
            return { case: "OK" };
        case _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGTERM:
            return { case: "Timed out by SIGTERM" };
        case _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGKILL:
            return { case: "Timed out by SIGKILL", stderr };
        case 1: // Workaround for SIGKILL not reported
            if (timeout > 0 && elapsed_time >= timeout + kill_delay)
                return { case: "Timed out by SIGKILL", stderr };
            break;
        case null:
            return { case: "Unknown exit status" };
    }
    return { case: "Exited with non-zero", exit_status, stderr };
}

const _KILL_DELAY = 10; // In seconds (s)
const _RUN_FAILURE_MSG = _("Failed to run the command '%s'.");
async function _run_entry(entry) {
    const { command, timeout } = entry;
    const result = await run_command(command, timeout, _KILL_DELAY);
    if (result.case === "OK") return;
    const name = entry.name !== "" ? entry.name : command;
    let failure;
    let cause = "";
    switch (result.case) {
        case "Failed to launch": {
            failure = _RUN_FAILURE_MSG.format(name);
            cause = result.message;
            break;
        }
        case "Exited with non-zero": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("It exited with status %d.").format(String(result.exit_status))}`;
            cause = result.stderr;
            break;
        }
        case "Timed out by SIGTERM": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("It exceeded its timeout and was terminated (SIGTERM).")}`;
            break;
        }
        case "Timed out by SIGKILL": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("It exceeded its timeout and was killed (SIGKILL), as it was still running %d seconds after the termination request (SIGTERM).").format(String(_KILL_DELAY))}`;
            cause = result.stderr;
            break;
        }
        case "Unknown exit status": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("Its exit status is unknown.")}`;
            break;
        }
    }
    cause = cause.trim();
    warn(cause !== "" ? `${failure}\n\n${cause}` : failure);
}
/** Runs the commands of the active entries simultaneously, each with its timeout then killed {@link _KILL_DELAY} seconds later if still running, and notifies each failure as a warning naming the entry, or its command if the name is empty. Resolves once all have ended. */
async function run_commands(entries) {
    await Promise.all(entries.filter(entry => entry.active).map(_run_entry));
}

/** @returns In e.g. `Saturday, 1 January 2000 at 12:34:56` if the system locale is `en-GB`. */
function get_datetime_as_fancy_locale_string(datetime) {
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = datetime;
    return new Date(
        Date.UTC(year, month - 1, day, hour, minute, second),
    ).toLocaleString(undefined, {
        dateStyle: "full",
        timeStyle: "medium",
        timeZone: "UTC",
    });
}

const Util = imports.misc.util;
/** As the default value of the read-only fields in `settings-schema.json` */
const _DISPLAY_FIELD_NULL_PLACEHOLDER = "unknown";
/** As the default value of the `*_last_save` read-only fields in `settings-schema.json` */
const _LAST_SAVE_NEVER_PLACEHOLDER = "never";
// As the indexes in `layout.pages` of `settings-schema.json`
const _CONTROL_SETTINGS_PAGE = 0;
const _THEMES_SETTINGS_PAGE = 1;
const _BACKGROUNDS_SETTINGS_PAGE = 2;
// Before Cinnamon 6.8, the lock screen can crash when the themes change right at a wake-up (https://github.com/linuxmint/cinnamon-desktop/pull/276)
const _MUST_DEFER_APPLY_WHEN_LOCKED = !is_at_least(6, 8, 0);
function launch(applet, metadata) {
    const disposers = [];
    const dispose = () => {
        while (disposers.length > 0) disposers.pop()();
    };
    applet.on_applet_removed_from_panel = dispose;
    // Terminal: writes the panel only after everything else is disposed
    const fail = (failure, error) => {
        exception(failure, error, shorten_applet_paths);
        dispose(); // So that nothing keeps running halfway
        applet.set_applet_icon_symbolic_name("on-error-symbolic");
        applet.on_applet_clicked = () =>
            // @ts-expect-error: Cinnamon ignores the return value
            void Util.spawn(["cinnamon-looking-glass"]);
        // @ts-expect-error: Cinnamon ignores the return value
        applet.on_applet_middle_clicked = () => {};
        applet.set_applet_tooltip(
            `${failure}\n${_("Click to open the error log…")}`,
        );
    };
    // MobX only logs the errors thrown in reactions to the console. During the launch, they are kept for its end, so that `fail` comes after every writer of the panel.
    let is_launched = false;
    const launch_reaction_errors = [];
    disposers.push(
        onReactionError(error => {
            if (is_launched) fail(_("Failed to react to a change"), error);
            else launch_reaction_errors.push(error);
        }),
    );
    try {
        _launch(applet, metadata, disposers, fail);
        is_launched = true;
        if (launch_reaction_errors.length > 0) throw launch_reaction_errors[0];
    } catch (error) {
        fail(_("Failed to start the applet"), error);
    }
}
function _launch(applet, metadata, disposers, fail) {
    const settings = new Applet_settings(applet, metadata.uuid);
    disposers.push(() => void settings.dispose());
    const { store: ui, dispose: dispose_ui } = create_settings_store(settings);
    disposers.push(dispose_ui);
    const system_themes = create_system_themes();
    disposers.push(() => void system_themes.dispose());
    const { store: themes, dispose: dispose_themes } =
        create_settings_store(system_themes);
    disposers.push(dispose_themes);
    const system_backgrounds = create_system_backgrounds();
    disposers.push(() => void system_backgrounds.dispose());
    const { store: backgrounds, dispose: dispose_backgrounds } =
        create_settings_store(system_backgrounds);
    disposers.push(dispose_backgrounds);
    const format_as_local_datetime = time => {
        const datetime = convert_unix_to_local_datetime(time, get$1());
        return datetime === null
            ? _DISPLAY_FIELD_NULL_PLACEHOLDER
            : get_datetime_as_fancy_locale_string(datetime);
    };
    const save_themes = action(mode => {
        ui[`${mode}_themes_color_scheme`] = themes.color_scheme;
        ui[`${mode}_themes_mouse_pointer`] = themes.mouse_pointer;
        ui[`${mode}_themes_applications`] = themes.applications;
        ui[`${mode}_themes_icons`] = themes.icons;
        ui[`${mode}_themes_desktop`] = themes.desktop;
        ui[`${mode}_themes_last_save`] = format_as_local_datetime(
            Math.floor(get()),
        );
    });
    const save_backgrounds = action(mode => {
        ui[`${mode}_backgrounds_is_slideshow`] = backgrounds.is_slideshow;
        ui[`${mode}_backgrounds_slideshow_source`] =
            backgrounds.slideshow_source;
        ui[`${mode}_backgrounds_slideshow_delay`] = backgrounds.slideshow_delay;
        ui[`${mode}_backgrounds_is_slideshow_random`] =
            backgrounds.is_slideshow_random;
        ui[`${mode}_backgrounds_picture_file`] = backgrounds.picture_file;
        ui[`${mode}_backgrounds_picture_aspect`] = backgrounds.picture_aspect;
        ui[`${mode}_backgrounds_color_shading`] = backgrounds.color_shading;
        ui[`${mode}_backgrounds_primary_color`] = backgrounds.primary_color;
        ui[`${mode}_backgrounds_secondary_color`] = backgrounds.secondary_color;
        ui[`${mode}_backgrounds_last_save`] = format_as_local_datetime(
            Math.floor(get()),
        );
    });
    const apply_themes = action(mode => {
        if (ui[`${mode}_themes_last_save`] === _LAST_SAVE_NEVER_PLACEHOLDER) {
            if (ui.are_themes_saved_on_change) {
                save_themes(mode); // As the look stays as it is
                info(
                    _(
                        "The themes preset was empty: set up the look you want in the system, it is saved automatically.",
                    ),
                    [
                        {
                            label: _("Open system settings"),
                            on_click: () =>
                                void Util.spawn([
                                    "cinnamon-settings",
                                    "themes",
                                ]),
                        },
                    ],
                );
            } else
                warn(
                    _(
                        "Failed to apply the themes preset: it is empty. Set up the look you want in the system, then save it in the applet's settings.",
                    ),
                    [
                        {
                            label: _("Open settings"),
                            on_click: () =>
                                void applet.configureApplet(
                                    _THEMES_SETTINGS_PAGE,
                                ),
                        },
                    ],
                );
            return;
        }
        themes.color_scheme = ui[`${mode}_themes_color_scheme`];
        themes.mouse_pointer = ui[`${mode}_themes_mouse_pointer`];
        themes.applications = ui[`${mode}_themes_applications`];
        themes.icons = ui[`${mode}_themes_icons`];
        themes.desktop = ui[`${mode}_themes_desktop`];
    });
    const apply_backgrounds = action(mode => {
        if (
            ui[`${mode}_backgrounds_last_save`] === _LAST_SAVE_NEVER_PLACEHOLDER
        ) {
            if (ui.are_backgrounds_saved_on_change) {
                save_backgrounds(mode); // As the backgrounds stay as they are
                info(
                    _(
                        "The backgrounds preset was empty: set up the backgrounds you want in the system, they are saved automatically.",
                    ),
                    [
                        {
                            label: _("Open system settings"),
                            on_click: () =>
                                void Util.spawn([
                                    "cinnamon-settings",
                                    "backgrounds",
                                ]),
                        },
                    ],
                );
            } else
                warn(
                    _(
                        "Failed to apply the backgrounds preset: it is empty. Save it from the system in the applet's settings.",
                    ),
                    [
                        {
                            label: _("Open settings"),
                            on_click: () =>
                                void applet.configureApplet(
                                    _BACKGROUNDS_SETTINGS_PAGE,
                                ),
                        },
                    ],
                );
            return;
        }
        backgrounds.is_slideshow = ui[`${mode}_backgrounds_is_slideshow`];
        backgrounds.slideshow_source =
            ui[`${mode}_backgrounds_slideshow_source`];
        backgrounds.slideshow_delay = ui[`${mode}_backgrounds_slideshow_delay`];
        backgrounds.is_slideshow_random =
            ui[`${mode}_backgrounds_is_slideshow_random`];
        backgrounds.picture_file = ui[`${mode}_backgrounds_picture_file`];
        backgrounds.picture_aspect = ui[`${mode}_backgrounds_picture_aspect`];
        backgrounds.color_shading = ui[`${mode}_backgrounds_color_shading`];
        backgrounds.primary_color = ui[`${mode}_backgrounds_primary_color`];
        backgrounds.secondary_color = ui[`${mode}_backgrounds_secondary_color`];
    });
    /** @returns Whether it changed */
    const set_if_changed = (key, value) => {
        if (ui[key] === value) return false;
        ui[key] = value;
        return true;
    };
    // Into the current appearance's preset, read when saving so that changing it alone saves nothing.
    // Dated only if something changed, so not right after applying it.
    const auto_save_themes = save => {
        if (!ui.are_themes_applied_on_change || !ui.are_themes_saved_on_change)
            return;
        const mode = ui.is_appearance_dark ? "dark" : "light";
        runInAction(() => {
            if (save(mode))
                ui[`${mode}_themes_last_save`] = format_as_local_datetime(
                    Math.floor(get()),
                );
        });
    };
    // Before `App` exists, so that at launch the look is saved into the mode it is displayed for, not into the one auto may switch to
    disposers.push(
        reaction(
            () =>
                ui.are_themes_applied_on_change
                && ui.are_themes_saved_on_change,
            () =>
                void auto_save_themes(mode =>
                    [
                        set_if_changed(
                            `${mode}_themes_color_scheme`,
                            themes.color_scheme,
                        ),
                        set_if_changed(
                            `${mode}_themes_mouse_pointer`,
                            themes.mouse_pointer,
                        ),
                        set_if_changed(
                            `${mode}_themes_applications`,
                            themes.applications,
                        ),
                        set_if_changed(`${mode}_themes_icons`, themes.icons),
                        set_if_changed(
                            `${mode}_themes_desktop`,
                            themes.desktop,
                        ),
                    ].includes(true),
                ),
            { fireImmediately: true },
        ),
    );
    disposers.push(
        reaction(
            () => themes.color_scheme,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_color_scheme`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => themes.mouse_pointer,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_mouse_pointer`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => themes.applications,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_applications`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => themes.icons,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_icons`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => themes.desktop,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_desktop`, value),
                ),
        ),
    );
    // Same as for the themes
    const auto_save_backgrounds = save => {
        if (
            !ui.are_backgrounds_applied_on_change
            || !ui.are_backgrounds_saved_on_change
        )
            return;
        const mode = ui.is_appearance_dark ? "dark" : "light";
        runInAction(() => {
            if (save(mode))
                ui[`${mode}_backgrounds_last_save`] = format_as_local_datetime(
                    Math.floor(get()),
                );
        });
    };
    disposers.push(
        reaction(
            () =>
                ui.are_backgrounds_applied_on_change
                && ui.are_backgrounds_saved_on_change,
            () =>
                void auto_save_backgrounds(mode =>
                    [
                        set_if_changed(
                            `${mode}_backgrounds_is_slideshow`,
                            backgrounds.is_slideshow,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_slideshow_source`,
                            backgrounds.slideshow_source,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_slideshow_delay`,
                            backgrounds.slideshow_delay,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_is_slideshow_random`,
                            backgrounds.is_slideshow_random,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_picture_file`,
                            backgrounds.picture_file,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_picture_aspect`,
                            backgrounds.picture_aspect,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_color_shading`,
                            backgrounds.color_shading,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_primary_color`,
                            backgrounds.primary_color,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_secondary_color`,
                            backgrounds.secondary_color,
                        ),
                    ].includes(true),
                ),
            { fireImmediately: true },
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.is_slideshow,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_is_slideshow`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.slideshow_source,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_slideshow_source`,
                        value,
                    ),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.slideshow_delay,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_slideshow_delay`,
                        value,
                    ),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.is_slideshow_random,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_is_slideshow_random`,
                        value,
                    ),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.picture_file,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_picture_file`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.picture_aspect,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_picture_aspect`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.color_shading,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_color_shading`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.primary_color,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_primary_color`, value),
                ),
        ),
    );
    disposers.push(
        reaction(
            () => backgrounds.secondary_color,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_secondary_color`,
                        value,
                    ),
                ),
        ),
    );
    const app_settings = {
        get is_appearance_dark() {
            return ui.is_appearance_dark;
        },
        get is_appearance_auto() {
            return ui.is_appearance_auto;
        },
        get manual_location() {
            return ui.is_location_auto
                ? null
                : {
                      latitude: ui.manual_latitude,
                      longitude: ui.manual_longitude,
                  };
        },
        get auto_twilights_level() {
            return ui.auto_twilights_level;
        },
        get manual_sunrise() {
            if (ui.is_sunrise_auto) return null;
            const { h, m, s } = ui.manual_sunrise;
            return { hour: h, minute: m, second: s };
        },
        get manual_sunset() {
            if (ui.is_sunset_auto) return null;
            const { h, m, s } = ui.manual_sunset;
            return { hour: h, minute: m, second: s };
        },
    };
    const app = new App(app_settings);
    disposers.push(() => void app.dispose());
    disposers.push(
        reaction(
            () => app_settings.is_appearance_auto,
            value => void (app.is_appearance_auto = value),
        ),
    );
    disposers.push(
        reaction(
            () => app_settings.manual_location,
            value => void (app.manual_location = value),
        ),
    );
    disposers.push(
        reaction(
            () => app_settings.auto_twilights_level,
            value => void (app.auto_twilights_level = value),
        ),
    );
    disposers.push(
        reaction(
            () => app_settings.manual_sunrise,
            value => void (app.manual_sunrise = value),
        ),
    );
    disposers.push(
        reaction(
            () => app_settings.manual_sunset,
            value => void (app.manual_sunset = value),
        ),
    );
    // An autorun, as the app can already change it while being created
    disposers.push(
        autorun(() => {
            const value = app.is_appearance_dark;
            runInAction(() => void (ui.is_appearance_dark = value));
        }),
    );
    disposers.push(
        reaction(
            () => ui.is_appearance_dark,
            value => void (app.is_appearance_dark = value),
        ),
    );
    const wait_until_allowed = _MUST_DEFER_APPLY_WHEN_LOCKED
        ? create_session_lock().wait_if_locked
        : () => Promise.resolve();
    // After `App` exists, so that at launch the mode is already aligned with the twilights and applied only once.
    // Asynchronous, so its errors are caught here, as MobX no longer sees them
    const apply_when_allowed = apply =>
        void wait_until_allowed()
            .then(apply)
            .catch(error => void fail(_("Failed to react to a change"), error));
    disposers.push(
        reaction(
            () => ui.is_appearance_dark,
            is_dark => {
                if (ui.are_themes_applied_on_change)
                    apply_when_allowed(
                        () => void apply_themes(is_dark ? "dark" : "light"),
                    );
            },
            { fireImmediately: true },
        ),
    );
    disposers.push(
        reaction(
            () => ui.is_appearance_dark,
            is_dark => {
                if (ui.are_backgrounds_applied_on_change)
                    apply_when_allowed(
                        () =>
                            void apply_backgrounds(is_dark ? "dark" : "light"),
                    );
            },
            { fireImmediately: true },
        ),
    );
    disposers.push(
        reaction(
            () => ui.is_appearance_dark,
            is_dark => {
                if (ui.are_commands_run_on_change)
                    apply_when_allowed(() =>
                        run_commands(
                            ui[is_dark ? "dark_commands" : "light_commands"],
                        ),
                    );
            },
            { fireImmediately: true },
        ),
    );
    // For a field computed by the applet. Reads it too, so that the calling reaction writes it again when something else overwrites it: the settings window (https://github.com/linuxmint/cinnamon/issues/14178) and its "Reset to defaults"
    const enforce_computed_field = (key, value) => {
        if (ui[key] !== value)
            // Read outside the action, to be tracked
            runInAction(() => void (ui[key] = value));
    };
    disposers.push(
        autorun(() => {
            if (app.is_appearance_unsynced !== null)
                enforce_computed_field(
                    "is_appearance_unsynced",
                    app.is_appearance_unsynced,
                );
        }),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "auto_latitude",
                    app.auto_location === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : String(app.auto_location.latitude),
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "auto_longitude",
                    app.auto_location === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : String(app.auto_location.longitude),
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "auto_sunrise",
                    app.auto_sunrise === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : get_datetime_as_fancy_locale_string(app.auto_sunrise),
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "auto_sunset",
                    app.auto_sunset === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : get_datetime_as_fancy_locale_string(app.auto_sunset),
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "next_update",
                    app.next_update === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : get_datetime_as_fancy_locale_string(app.next_update),
                ),
        ),
    );
    // A dependency of the settings window takes a single key or its negation, so a combined condition is computed into a hidden field
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "is_any_twilight_auto",
                    ui.is_sunrise_auto || ui.is_sunset_auto,
                ),
        ),
    );
    // Copying applies the other preset, which the auto save then records into the current one, so not when the other preset is empty
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_light_themes",
                    ui.are_themes_saved_on_change
                        && ui.is_appearance_dark
                        && ui.light_themes_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_dark_themes",
                    ui.are_themes_saved_on_change
                        && !ui.is_appearance_dark
                        && ui.dark_themes_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_light_backgrounds",
                    ui.are_backgrounds_saved_on_change
                        && ui.is_appearance_dark
                        && ui.light_backgrounds_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    disposers.push(
        autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_dark_backgrounds",
                    ui.are_backgrounds_saved_on_change
                        && !ui.is_appearance_dark
                        && ui.dark_backgrounds_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    const open_location_system_settings_button = {
        label: _("Open system settings"),
        on_click: () => void Util.spawn(["cinnamon-settings", "calendar"]),
    };
    const open_applet_settings_button = {
        label: _("Open applet settings"),
        on_click: () => void applet.configureApplet(_CONTROL_SETTINGS_PAGE),
    };
    const FAILURE_REPORTS = {
        unknown_location: {
            message: _(
                "Failed to compute the twilights: the system's timezone has no known location. Set the region and city in the system settings, or set the location manually in the applet settings.",
            ),
            buttons: [
                open_location_system_settings_button,
                open_applet_settings_button,
            ],
        },
        no_twilights: {
            message: _(
                "Failed to compute the twilights: none occurs within a year at the location. Set the location or the twilights manually in the applet settings.",
            ),
            buttons: [open_applet_settings_button],
        },
        unknown_timezone: {
            message: _(
                "Failed to compute the twilights: the system's timezone is unknown. Set the region and city in the system settings.",
            ),
            buttons: [open_location_system_settings_button],
        },
    };
    disposers.push(
        autorun(() => {
            if (app.failure !== null) {
                const { message, buttons } = FAILURE_REPORTS[app.failure];
                warn(message, buttons);
            }
        }),
    );
    disposers.push(
        autorun(
            () =>
                void applet.set_applet_icon_symbolic_name(
                    ui.is_appearance_auto
                        ? app.failure !== null
                            ? "on-warning-symbolic"
                            : app.is_appearance_unsynced
                              ? "auto-inverted-symbolic"
                              : "auto-symbolic"
                        : app.is_appearance_dark
                          ? "dark-symbolic"
                          : "light-symbolic",
                ),
        ),
    );
    const CONTROLS_TOOLTIP =
        `<b>${_("Click")}</b>${_(":")} ${_("toggle light/dark appearance")}\n`
        + `<b>${_("Middle-click")}</b>${_(":")} ${_("toggle auto mode")}`;
    disposers.push(
        autorun(() => {
            const status = ui.is_appearance_auto
                ? app.failure !== null
                    ? FAILURE_REPORTS[app.failure].message
                    : app.is_appearance_unsynced
                      ? _("Auto mode overridden")
                      : _("Auto mode")
                : app.is_appearance_dark
                  ? _("Manual dark")
                  : _("Manual light");
            applet.set_applet_tooltip(
                `${GLib$1.markup_escape_text(status, -1)}\n\n${CONTROLS_TOOLTIP}`,
                true,
            );
        }),
    );
    // Bound by the panel click and the keyboard shortcut, at too deep a nesting for the call to read there
    const toggle_appearance_dark = () =>
        void runInAction(
            () => void (ui.is_appearance_dark = !ui.is_appearance_dark),
        );
    // @ts-expect-error: Cinnamon ignores the return value
    applet.on_applet_clicked = toggle_appearance_dark;
    applet.on_applet_middle_clicked = () =>
        // @ts-expect-error: Cinnamon ignores the return value
        void runInAction(
            () => void (ui.is_appearance_auto = !ui.is_appearance_auto),
        );
    let unbind_keybinding = null;
    disposers.push(() => void unbind_keybinding?.());
    disposers.push(
        autorun(() => {
            unbind_keybinding?.();
            unbind_keybinding = null;
            const value = ui.appearance_keybinding;
            if (value !== "")
                // No shortcut set
                try {
                    unbind_keybinding = bind(value, toggle_appearance_dark);
                } catch (error) {
                    exception(
                        _("Failed to set the keyboard shortcut"),
                        error,
                        shorten_applet_paths,
                    );
                }
        }),
    );
    settings.subscribe_to_button(
        "on_open_location_system_settings",
        () => void Util.spawn(["cinnamon-settings", "calendar"]),
    );
    settings.subscribe_to_button(
        "on_open_themes_system_settings",
        () => void Util.spawn(["cinnamon-settings", "themes"]),
    );
    settings.subscribe_to_button(
        "on_open_backgrounds_system_settings",
        () => void Util.spawn(["cinnamon-settings", "backgrounds"]),
    );
    settings.subscribe_to_button(
        "on_save_light_themes_from_system",
        () => void save_themes("light"),
    );
    settings.subscribe_to_button(
        "on_save_dark_themes_from_system",
        () => void save_themes("dark"),
    );
    settings.subscribe_to_button(
        "on_apply_light_themes",
        () => void apply_themes("light"),
    );
    settings.subscribe_to_button(
        "on_apply_dark_themes",
        () => void apply_themes("dark"),
    );
    settings.subscribe_to_button(
        "on_copy_light_themes_to_dark",
        () => void apply_themes("light"),
    );
    settings.subscribe_to_button(
        "on_copy_dark_themes_to_light",
        () => void apply_themes("dark"),
    );
    settings.subscribe_to_button(
        "on_save_light_backgrounds_from_system",
        () => void save_backgrounds("light"),
    );
    settings.subscribe_to_button(
        "on_save_dark_backgrounds_from_system",
        () => void save_backgrounds("dark"),
    );
    settings.subscribe_to_button(
        "on_apply_light_backgrounds",
        () => void apply_backgrounds("light"),
    );
    settings.subscribe_to_button(
        "on_apply_dark_backgrounds",
        () => void apply_backgrounds("dark"),
    );
    settings.subscribe_to_button(
        "on_copy_light_backgrounds_to_dark",
        () => void apply_backgrounds("light"),
    );
    settings.subscribe_to_button(
        "on_copy_dark_backgrounds_to_light",
        () => void apply_backgrounds("dark"),
    );
    settings.subscribe_to_button(
        "on_run_light_commands",
        () => void run_commands(ui.light_commands),
    );
    settings.subscribe_to_button(
        "on_run_dark_commands",
        () => void run_commands(ui.dark_commands),
    );
}

export { launch };
