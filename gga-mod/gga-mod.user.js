// ==UserScript==
// @name         gga-mod
// @namespace    https://github.com/will-quinones/userscripts
// @version      1.6.0
// @description  Conserva el progreso y el estado de los ejercicios al recargar o volver a una lección, y usa Enter para reintentar, avanzar, enviar o completar.
// @match        https://*.globalgrowth.academy/*
// @updateURL    https://raw.githubusercontent.com/will-quinones/userscripts/main/gga-mod/gga-mod.user.js
// @downloadURL  https://raw.githubusercontent.com/will-quinones/userscripts/main/gga-mod/gga-mod.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    // El atajo pertenece solo a las lecciones, incluso al navegar sin recargar.
    function isLesson() {
        return location.hostname === 'lessons.globalgrowth.academy' && location.pathname.startsWith('/lessons/');
    }

    const fields = 'input:not([type]), input[type="text"], textarea';
    const buttons = 'button, [role="button"], a';
    const drafts = new WeakMap();
    let latest;

    // GGA guarda el paso y las respuestas solo en el estado de React. Conservamos una
    // instantánea por lección en esta pestaña y la aplicamos al recargar o volver atrás.
    const progressKey = 'gga-mod:progress:v1';
    const savedExercises = new Set([
        'vocab', 'mcq', 'fill', 'speaking', 'matching', 'ordering',
        'classification', 'sentencebuilder', 'writing', 'timeline',
        'shortanswer', 'audionotes', 'annotation', 'forum', 'exitticket',
    ]);
    const signatures = new WeakMap();
    let activePath = location.pathname;

    function visit(fiber, callback, path = '0') {
        if (callback(fiber, path) === false) return false;
        let index = 0;
        for (let child = fiber.child; child; child = child.sibling) {
            if (visit(child, callback, `${path}.${index++}`) === false) return false;
        }
    }

    function hasDispatch(fiber) {
        for (let hook = fiber.memoizedState; hook; hook = hook.next) {
            if (hook.queue?.dispatch) return true;
        }
        return false;
    }

    function lessonState() {
        if (!document.querySelector('main') || !document.querySelector('footer')) return;
        const root = document.getElementById('root');
        const key = root && Object.keys(root).find(name => name.startsWith('__reactContainer$'));
        const tree = root?.[key]?.stateNode?.current;
        if (!tree) return;
        let result;
        visit(tree, fiber => {
            if (typeof fiber.type !== 'function') return;
            for (let hook = fiber.memoizedState; hook; hook = hook.next) {
                const lesson = hook.memoizedState;
                if (!Array.isArray(lesson?.steps)) continue;
                // En el componente de lección siguen: carga, error, paso y respuestas.
                const position = hook.next?.next?.next;
                const answers = position?.next;
                const step = position?.memoizedState;
                if (!Number.isInteger(step) || !lesson.steps[step] || !position.queue?.dispatch ||
                    !answers?.queue?.dispatch || !answers.memoizedState || Array.isArray(answers.memoizedState)) continue;
                result = { fiber, lesson, steps: lesson.steps, step, position, answers };
                return false;
            }
        });
        if (!result) return;
        // _c recibe el bloque y lo pasa al ejercicio; el estado editable vive en el ejercicio.
        visit(result.fiber, fiber => {
            if (result.exercise) return false;
            if (typeof fiber.type !== 'function') return;
            if (fiber.memoizedProps?.block === result.steps[result.step] && hasDispatch(fiber)) {
                result.exercise = fiber;
                return false;
            }
        });
        return result;
    }

    function exerciseFields(state, callback) {
        if (!state.exercise || !savedExercises.has(state.steps[state.step].type)) return;
        visit(state.exercise, (fiber, path) => {
            if (typeof fiber.type !== 'function') return;
            let index = 0;
            for (let hook = fiber.memoizedState; hook; hook = hook.next, index++) {
                if (hook.queue?.dispatch) callback(`${path}:${fiber.type.name}:${index}`, hook);
            }
        });
    }

    // Descarta estados con objetos del navegador (voces, audio, nodos) que JSON no puede reconstruir.
    function serializable(value) {
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
        if (typeof value === 'number') return Number.isFinite(value);
        if (typeof value !== 'object') return false;
        if (Object.prototype.toString.call(value) === '[object Set]') return [...value].every(serializable);
        if (Array.isArray(value)) return value.every(serializable);
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return false;
        return Object.values(value).every(serializable);
    }

    // Algunos ejercicios usan Set; JSON lo convertiría en un objeto vacío.
    function encode(value) {
        if (Object.prototype.toString.call(value) === '[object Set]') return { __ggaSet: [...value] };
        if (Array.isArray(value)) return value.map(encode);
        if (value && typeof value === 'object') {
            const result = {};
            for (const key of Object.keys(value)) result[key] = encode(value[key]);
            return result;
        }
        return value;
    }

    function decode(value) {
        if (Array.isArray(value)) return value.map(decode);
        if (value && typeof value === 'object') {
            if (Array.isArray(value.__ggaSet)) return new Set(value.__ggaSet);
            const result = {};
            for (const key of Object.keys(value)) result[key] = decode(value[key]);
            return result;
        }
        return value;
    }

    function lessonPath(state) {
        if (typeof state.lesson.slug === 'string' && state.lesson.slug) return `/lessons/${state.lesson.slug}`;
        return isLesson() ? location.pathname : activePath;
    }

    function signature(state) {
        let value = signatures.get(state.lesson);
        if (value) return value;
        // Los índices de los componentes solo son válidos para la misma compilación y contenido.
        const text = `${document.querySelector('script[type="module"][src]')?.src}\n${JSON.stringify(state.steps)}`;
        let hash = 2166136261;
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        value = (hash >>> 0).toString(36);
        signatures.set(state.lesson, value);
        return value;
    }

    function readProgress() {
        try { return JSON.parse(sessionStorage.getItem(progressKey)) || {}; } catch { return {}; }
    }

    function writeProgress(all) {
        try { sessionStorage.setItem(progressKey, JSON.stringify(all)); } catch { /* El navegador puede bloquear el almacenamiento de sesión. */ }
    }

    function isCompleted() {
        return [...document.querySelectorAll('h1')].some(heading => heading.textContent.includes('Lección completada'));
    }

    function isAdmin() {
        return location.pathname.startsWith('/admin/');
    }

    if (location.hostname === 'lessons.globalgrowth.academy') {
        let pending;
        let restoredFor;
        let saveTimer;

        function save() {
            try {
                if (pending || isAdmin()) return;
                const all = readProgress();
                if (isCompleted()) {
                    if (all[activePath]) { delete all[activePath]; writeProgress(all); }
                    return;
                }
                const state = lessonState();
                if (!state) return;
                const path = lessonPath(state);
                activePath = path;
                const values = {};
                exerciseFields(state, (key, hook) => {
                    if (serializable(hook.memoizedState)) values[key] = encode(hook.memoizedState);
                });
                const data = {
                    signature: signature(state), step: state.step,
                    answers: state.answers.memoizedState, values,
                };
                const serialized = JSON.stringify(data);
                if (all[path] && JSON.stringify(all[path]) === serialized) return;
                delete all[path];
                all[path] = data;
                const keys = Object.keys(all);
                for (let i = 0; i < keys.length - 20; i++) delete all[keys[i]];
                writeProgress(all);
            } catch { /* Sin una instantánea legible, la lección inicia normalmente. */ }
        }

        function scheduleSave() {
            if (saveTimer) return;
            saveTimer = setTimeout(() => { saveTimer = null; save(); }, 250);
        }

        function handleState() {
            if (isAdmin()) return false;
            const state = lessonState();
            if (!state) return false;
            const path = lessonPath(state);
            activePath = path;
            if (pending && pending.path !== path) pending = null;
            if (pending) {
                if (state.step === pending.step) {
                    exerciseFields(state, (key, hook) => {
                        if (Object.hasOwn(pending.values, key)) hook.queue.dispatch(decode(pending.values[key]));
                    });
                    pending = null;
                }
                return true;
            }
            // Cada montaje de la lección decide una sola vez si recupera su instantánea.
            if (restoredFor === state.lesson) return false;
            restoredFor = state.lesson;
            const saved = readProgress()[path];
            if (!saved || saved.signature !== signature(state) || !state.steps[saved.step]) return false;
            pending = { ...saved, path };
            state.answers.queue.dispatch(saved.answers);
            if (state.step !== saved.step) state.position.queue.dispatch(saved.step);
            // React puede no emitir mutaciones si la salida no cambia; reintenta aplicar el paso.
            const target = pending;
            let tries = 0;
            setTimeout(function poll() {
                if (pending !== target) return;
                handleState();
                if (pending !== target) return;
                if (++tries < 20) setTimeout(poll, 50);
                else {
                    // Si la lección cambió de estructura, no bloquees los guardados futuros.
                    pending = null;
                    scheduleSave();
                }
            }, 50);
            return true;
        }

        new MutationObserver(() => {
            try {
                if (!handleState()) scheduleSave();
            } catch { /* La estructura interna de GGA puede cambiar. */ }
        }).observe(document, { childList: true, subtree: true, characterData: true });

        // popstate llega con la URL ya cambiada; se guarda la lección aún montada.
        window.addEventListener('pagehide', save);
        window.addEventListener('popstate', save);
        window.addEventListener('click', save, true);
        window.addEventListener('input', scheduleSave, true);
        try { handleState(); } catch { /* La lección aún no está montada. */ }
    }

    window.addEventListener('input', ({ target }) => {
        if (!isLesson() || !target.matches?.(fields) || target.form?.querySelector('input[type="password"]')) return;
        latest = { field: target, value: target.value, url: location.href };
        // La oración conserva su contenedor aunque la app reemplace el input por texto.
        for (let node = target.parentElement; node && node !== document.body; node = node.parentElement) {
            if (node.querySelectorAll(fields).length > 1) break;
            drafts.set(node, latest);
        }
    }, true);

    function isRetry(button) {
        return button && !button.matches(':disabled, [aria-disabled="true"]') &&
            button.textContent.trim().toLowerCase() === 'reintentar' && button.getClientRects().length;
    }

    function isNext(button) {
        const label = button.getAttribute('aria-label') || button.textContent;
        return /^siguiente\s*→?$/i.test(label.trim()) &&
            !button.closest(':disabled, [aria-disabled="true"], [inert]') &&
            button.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            getComputedStyle(button).pointerEvents !== 'none';
    }

    function isSend(button) {
        return button && button.textContent.trim().toLowerCase() === 'enviar' &&
            !button.matches(':disabled, [aria-disabled="true"]') &&
            button.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            getComputedStyle(button).pointerEvents !== 'none';
    }

    function isComplete(button) {
        const label = button.getAttribute('aria-label') || button.textContent;
        return /^✓?\s*completar$/i.test(label.trim()) &&
            !button.closest(':disabled, [aria-disabled="true"], [inert]') &&
            button.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            getComputedStyle(button).pointerEvents !== 'none';
    }

    function findDraft(button) {
        for (let node = button.parentElement; node && node !== document.body; node = node.parentElement) {
            const draft = drafts.get(node);
            if (draft?.url === location.href) return { node, draft };
            if (node.querySelectorAll(fields).length > 1) break;
        }
    }

    window.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !isLesson() || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey) return;
        const focused = document.activeElement;
        const focusedButton = focused?.closest?.(buttons);
        const candidates = [...document.querySelectorAll(buttons)];
        let button = isRetry(focusedButton) ? focusedButton : null;
        if (!button && !focusedButton && (focused === document.body || focused === latest?.field)) {
            button = candidates.find(candidate =>
                isRetry(candidate) && latest && findDraft(candidate)?.draft === latest);
        }
        if (!button) {
            const send = candidates.find(isSend);
            const rating = focusedButton && /^[1-5]$/.test(focusedButton.textContent.trim());
            const inExercise = focusedButton
                ? focusedButton === send || rating
                : focused === document.body || focused === latest?.field || focused?.tagName === 'TEXTAREA';
            if (send && inExercise && focused?.tagName !== 'INPUT' && !focused?.isContentEditable) {
                button = send;
            }
        }
        if (!button && (focused === document.body || focused?.readOnly || focused?.disabled) &&
            !focused?.isContentEditable) {
            button = candidates.find(candidate => isNext(candidate) || isComplete(candidate));
        }
        if (!button) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) button.click();
    }, true);

    window.addEventListener('click', event => {
        if (!isLesson()) return;
        const button = event.target.closest?.(buttons);
        if (!isRetry(button)) return;
        const match = findDraft(button);
        if (!match) return;
        const { node, draft } = match;
        const deadline = performance.now() + 1500;
        function restore() {
            if (!node.isConnected || location.href !== draft.url) return;
            const field = [...node.querySelectorAll(fields)].find(input =>
                !input.disabled && !input.readOnly && input.getClientRects().length);
            if (isRetry(button) || !field) {
                if (performance.now() < deadline) requestAnimationFrame(restore);
                return;
            }
            // El setter nativo y el evento actualizan también el estado de la aplicación.
            const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, draft.value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
        }
        requestAnimationFrame(restore);
    }, true);
})();
