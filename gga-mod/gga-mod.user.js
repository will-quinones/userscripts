// ==UserScript==
// @name         gga-mod
// @namespace    https://github.com/will-quinones/userscripts
// @version      1.3.0
// @description  Recupera el progreso al recargar una lección y usa Enter para reintentar o avanzar.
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

    // GGA mantiene el paso y las respuestas en React; guardar el HTML no restaura
    // ese estado. Solo tomamos una instantánea al salir y la usamos al recargar.
    const checkpointKey = 'gga-mod:reload:v1';
    const textExercises = new Set(['fill', 'shortanswer', 'mcq', 'vocab']);

    function visit(fiber, callback, path = '0') {
        callback(fiber, path);
        let index = 0;
        for (let child = fiber.child; child; child = child.sibling) {
            visit(child, callback, `${path}.${index++}`);
        }
    }

    function lessonState() {
        if (!isLesson() || !document.querySelector('main') || !document.querySelector('footer')) return;
        const root = document.getElementById('root');
        const key = root && Object.keys(root).find(name => name.startsWith('__reactContainer$'));
        const tree = root?.[key]?.stateNode?.current;
        if (!tree) return;
        let result;
        visit(tree, fiber => {
            if (typeof fiber.type !== 'function') return;
            const block = fiber.memoizedProps?.block;
            if (result && block === result.steps[result.step] && !result.exercise) {
                result.exercise = fiber;
            }
            for (let hook = fiber.memoizedState; hook; hook = hook.next) {
                const lesson = hook.memoizedState;
                if (!Array.isArray(lesson?.steps)) continue;
                // En el componente de lección siguen: carga, error, paso y respuestas.
                const position = hook.next?.next?.next;
                const answers = position?.next;
                const step = position?.memoizedState;
                if (!Number.isInteger(step) || !lesson.steps[step] || !position.queue?.dispatch ||
                    !answers?.queue?.dispatch || !answers.memoizedState || Array.isArray(answers.memoizedState)) continue;
                result = { steps: lesson.steps, step, position, answers };
                break;
            }
        });
        return result;
    }

    function exerciseFields(state, callback) {
        if (!state.exercise || !textExercises.has(state.steps[state.step].type)) return;
        visit(state.exercise, (fiber, path) => {
            if (typeof fiber.type !== 'function') return;
            let index = 0;
            for (let hook = fiber.memoizedState; hook; hook = hook.next, index++) {
                if (hook.queue?.dispatch) callback(`${path}:${fiber.type.name}:${index}`, hook);
            }
        });
    }

    function signature(state) {
        // Los índices de los componentes solo son válidos para la misma compilación y contenido.
        return JSON.stringify([document.querySelector('script[type="module"][src]')?.src, state.steps]);
    }

    if (location.hostname === 'lessons.globalgrowth.academy') {
        let pending;
        function save() {
            try {
                if (pending) return;
                sessionStorage.removeItem(checkpointKey);
                const state = lessonState();
                if (!state) return;
                const values = {};
                exerciseFields(state, (key, hook) => { values[key] = hook.memoizedState; });
                sessionStorage.setItem(checkpointKey, JSON.stringify({
                    url: location.href, signature: signature(state), step: state.step,
                    answers: state.answers.memoizedState, values,
                }));
            } catch { /* El navegador puede bloquear el almacenamiento de sesión. */ }
        }
        window.addEventListener('pagehide', save);
        try {
            const saved = JSON.parse(sessionStorage.getItem(checkpointKey));
            if (performance.getEntriesByType('navigation')[0]?.type === 'reload' && saved?.url === location.href) {
                pending = saved;
            } else sessionStorage.removeItem(checkpointKey);
        } catch { /* Sin una instantánea legible, la lección inicia normalmente. */ }
        if (pending) {
            let moved = false;
            const observer = new MutationObserver(() => {
                const state = lessonState();
                if (!state) return;
                if (signature(state) === pending.signature && state.steps[pending.step]) {
                    if (!moved) {
                        moved = true;
                        state.answers.queue.dispatch(pending.answers);
                        state.position.queue.dispatch(pending.step);
                        if (state.step !== pending.step) return;
                    }
                    if (state.step === pending.step) {
                        exerciseFields(state, (key, hook) => {
                            if (Object.hasOwn(pending.values, key)) hook.queue.dispatch(pending.values[key]);
                        });
                    }
                }
                pending = null;
                observer.disconnect();
                sessionStorage.removeItem(checkpointKey);
            });
            observer.observe(document, { childList: true, subtree: true, characterData: true });
        }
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
        let button = focused?.closest(buttons);
        if (!isRetry(button)) {
            if (button || (focused !== document.body && focused !== latest?.field)) return;
            const candidates = [...document.querySelectorAll(buttons)];
            button = candidates.find(candidate =>
                isRetry(candidate) && latest && findDraft(candidate)?.draft === latest);
            if (!button && (focused === document.body || focused?.readOnly || focused?.disabled) &&
                !focused?.isContentEditable) {
                button = candidates.find(isNext);
            }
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
