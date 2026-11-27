// ==UserScript==
// @name         GGA — Reintentar con Enter
// @namespace    https://github.com/will-quinones/userscripts
// @version      1.0.0
// @description  Recupera lo escrito al reintentar una oración con Enter o con el botón.
// @match        https://lessons.globalgrowth.academy/lessons/*
// @updateURL    https://raw.githubusercontent.com/will-quinones/userscripts/main/gga-reintentar/gga-reintentar.user.js
// @downloadURL  https://raw.githubusercontent.com/will-quinones/userscripts/main/gga-reintentar/gga-reintentar.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const fields = 'input:not([type]), input[type="text"], textarea';
    const buttons = 'button, [role="button"], a';
    const drafts = new WeakMap();
    let latest;

    window.addEventListener('input', ({ target }) => {
        if (!target.matches?.(fields) || target.form?.querySelector('input[type="password"]')) return;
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

    function findDraft(button) {
        for (let node = button.parentElement; node && node !== document.body; node = node.parentElement) {
            const draft = drafts.get(node);
            if (draft?.url === location.href) return { node, draft };
            if (node.querySelectorAll(fields).length > 1) break;
        }
    }

    window.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey) return;
        const focused = document.activeElement;
        let button = focused?.closest(buttons);
        if (!isRetry(button)) {
            if (button || (focused !== document.body && focused !== latest?.field)) return;
            button = [...document.querySelectorAll(buttons)].find(candidate =>
                isRetry(candidate) && latest && findDraft(candidate)?.draft === latest);
        }
        if (!button) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) button.click();
    }, true);

    window.addEventListener('click', event => {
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
