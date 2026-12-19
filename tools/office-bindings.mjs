// SPDX-License-Identifier: MPL-2.0
// This build of Emscripten generates two kinds of method adapters with
// Function(). Use closures for the same synchronous ABI instead, so neither
// workers nor the application need an unsafe-eval exemption.
function replaceSection(source, start, end, replacement) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0 || from !== source.lastIndexOf(start)) {
    throw new Error('Review the updated LibreOffice JS bindings before building.');
  }
  return source.slice(0, from) + replacement + source.slice(to);
}

export function officeBindings(source) {
  const wrappers = replaceSection(source, 'var closureArgs=[humanName,throwBindingError,cppInvokerFunc',
    'return createNamedFunction(humanName,invokerFn)', `
      function invokerFn(...values) {
        checkArgCount(values.length, minArgs, expectedArgCount, humanName, throwBindingError);
        const stack = needsDestructorStack ? [] : null;
        const first = isClassMethodFunc ? 1 : 2;
        const args = [];
        for (let i = first; i < argTypes.length; ++i) {
          args.push(argTypes[i].toWireType(stack, i === 1 ? this : values[i - 2]));
        }
        const rv = cppInvokerFunc(cppTargetFunc, ...args);
        if (stack) runDestructors(stack);
        else for (let i = first; i < argTypes.length; ++i) {
          const dispose = argTypes[i].destructorFunction;
          if (dispose) dispose(args[i - first]);
        }
        if (returns) return argTypes[0].fromWireType(rv);
      }
    `);
  const patched = replaceSection(wrappers, 'var functionBody=`return function (obj, func, destructorsRef, args)',
    'var functionName=`methodCaller<', `
      function invokerFunction(obj, func, destructorsRef, ptr) {
        const args = types.map(type => {
          const value = type.readValueFromPointer(ptr);
          ptr += type.argPackAdvance;
          return value;
        });
        const rv = kind === 1 ? Reflect.construct(func, args) : func.apply(obj, args);
        if (!retType.isVoid) return emval_returnValue(retType, destructorsRef, rv);
      }
    `);
  if (patched.includes('newFunc(Function,')) throw new Error('Unexpected dynamic Office binding.');
  return patched;
}

// Upstream issue #19: a second, concurrent desktop initialization races the
// headless kit, while creating extra pthreads during a synchronous save can
// stall the same thread needed to start them. Allocate them before loading.
function substitute(source, key, replacement) {
  if (source.split(key).length !== 2) throw new Error('Review the pinned LibreOffice worker configuration.');
  return source.replace(key, replacement);
}

export function officeScript(source) {
  return officeBindings(substitute(source, 'var pthreadPoolSize=4;', 'var pthreadPoolSize=8;'));
}

export function officeWorker(source) {
  const worker = substitute(source, 'self.Module={mainScriptUrlOrBlob:',
    'self.Module={noInitialRun:true,mainScriptUrlOrBlob:');
  // This classic worker is dedicated to one conversion. Keep its document
  // diagnostics local to the engine, including paths in the virtual FS.
  return 'self.console.log=self.console.warn=self.console.error=()=>{};\n' + worker;
}
