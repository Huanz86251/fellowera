import { isCompositionKey } from '../shared/keyboard.js';
import { EditorSelection, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, logException, showTooltip } from '@codemirror/view';
import { definitionTokenAt, definitionTokens } from './definitionNavigation.js';

const hoverTime = 600;
const transferTime = 220;
const dragDistance = 5;
const mark = Decoration.mark({ class: 'cm-latex-definition-link' });
const setModified = StateEffect.define();
const setPeek = StateEffect.define();
export const invalidateDefinitionPreview = StateEffect.define();
const definitionUI = StateField.define({
  create: () => ({ modified: false, peek: null }),
  update(value, transaction) {
    let { modified, peek } = value;
    if (transaction.docChanged || transaction.selection) peek = null;
    for (const effect of transaction.effects) {
      if (effect.is(setModified)) modified = effect.value;
      else if (effect.is(setPeek)) peek = effect.value;
      else if (effect.is(invalidateDefinitionPreview)) peek = null;
    }
    return modified === value.modified && peek === value.peek ? value : { modified, peek };
  },
  provide: field => [
    EditorView.editorAttributes.from(field, value => value.modified ? { class: 'cm-latex-definition-mod' } : {}),
    showTooltip.from(field, value => value.peek),
  ],
});

function editorBusy(view, event) {
  return view.compositionStarted || event?.getModifierState?.('AltGraph');
}

function blocked(view, event) {
  return editorBusy(view, event) || (event && isCompositionKey(event));
}

function commandModifier(event, platform) {
  return platform() === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function mouseCommand(view, event, platform) {
  return event.button === 0 && event.detail <= 1 &&
    event.pointerType !== 'touch' && !event.shiftKey && !event.altKey &&
    commandModifier(event, platform) && !blocked(view, event);
}

function moved(start, end) {
  return Math.max(Math.abs(start.clientX - end.clientX), Math.abs(start.clientY - end.clientY)) > dragDistance;
}

function pointerPosition(view, event, target = event.target) {
  if (!view.contentDOM.contains(target) || !target.closest?.('.cm-line')) return null;
  const point = view.posAndSideAtCoords({ x: event.clientX, y: event.clientY });
  if (!point) return null;
  const offset = point.pos - Number(point.assoc < 0);
  if (offset < 0 || offset >= view.state.doc.length) return null;
  const rect = view.coordsForChar(offset);
  return rect && event.clientX >= rect.left && event.clientX <= rect.right &&
    event.clientY >= rect.top && event.clientY <= rect.bottom ? point : null;
}

function createCard(view, model, labels, { focus, activate, enter, leave, dismiss, mounted }) {
  const doc = view.dom.ownerDocument;
  function element(tag, className, value) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (value != null) node.textContent = value;
    return node;
  }

  const dom = element('section', 'latex-definition-peek');
  dom.dir = doc.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
  dom.setAttribute('aria-label', labels.preview);
  dom.tabIndex = -1;
  const title = element('strong', 'latex-definition-peek-title', model.title);
  title.dir = 'auto';
  dom.append(title);

  if (model.details?.length) {
    const details = element('div', 'latex-definition-peek-details');
    for (const { label, value } of model.details) {
      const row = element('p');
      if (label) row.append(element('span', 'latex-definition-peek-label', label));
      row.append(element('bdi', '', value));
      details.append(row);
    }
    dom.append(details);
  }
  if (model.message) dom.append(element('p', 'latex-definition-peek-message', model.message));

  const actions = element('div', 'latex-definition-peek-actions');
  function button(label, action, description, primary) {
    const control = element('button', primary ? 'latex-definition-peek-open' : '');
    control.type = 'button';
    control.setAttribute('aria-label', label);
    control.append(element('bdi', '', label));
    if (description) {
      control.setAttribute('aria-description', description);
      control.append(element('bdi', 'latex-definition-peek-location', description));
    }
    control.addEventListener('click', () => activate(action));
    actions.append(control);
  }
  for (const target of model.targets ?? []) button(target.label || labels.open, target.action, target.description, true);
  if (model.showPdf) button(labels.pdf, model.showPdf);
  if (actions.childElementCount) dom.append(actions);

  dom.addEventListener('pointerenter', enter);
  dom.addEventListener('pointerleave', leave);
  dom.addEventListener('focusin', enter);
  dom.addEventListener('focusout', event => {
    if (!dom.contains(event.relatedTarget)) queueMicrotask(leave);
  });
  dom.addEventListener('keydown', event => {
    if (isCompositionKey(event)) return;
    if (event.key !== 'Escape' || editorBusy(view, event)) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss(true);
  });
  return {
    dom,
    mount() {
      mounted(dom);
      if (focus) (actions.firstElementChild ?? dom).focus({ preventScroll: true });
    },
    destroy() { mounted(null); },
  };
}

export function sourceDefinitionLinks({ platform, origin, visit, preview, labels }) {
  const interaction = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.document = view.dom.ownerDocument;
      this.window = this.document.defaultView;
      this.decorations = Decoration.none;
      this.listeners = new this.window.AbortController();
      const { signal } = this.listeners;
      view.dom.addEventListener('pointermove', event => this.track(event), { signal });
      view.dom.addEventListener('pointerleave', () => {
        this.overSource = false;
        this.cancelHover();
        this.leave();
      }, { signal });
      this.document.addEventListener('pointerdown', event => this.press(event), { capture: true, signal });
      this.document.addEventListener('pointercancel', () => { this.gesture = null; }, { signal });
      this.window.addEventListener('keydown', event => this.modifier(event), { capture: true, signal });
      this.window.addEventListener('keyup', event => this.modifier(event), { capture: true, signal });
      this.window.addEventListener('blur', () => {
        this.gesture = null;
        this.overSource = false;
        this.cancelHover();
        this.dismiss();
        this.toggleModifier(false);
      }, { signal });
    }

    tokens() {
      const doc = this.view.state.doc;
      if (this.indexDoc !== doc) {
        this.indexDoc = doc;
        this.index = definitionTokens(doc.toString());
        this.marks = null;
      }
      return this.index;
    }

    point(event, target) {
      const point = pointerPosition(this.view, event, target);
      if (!point) return null;
      const token = definitionTokenAt(this.tokens(), point.pos, point.assoc);
      return token ? { ...point, token } : null;
    }

    modifier(event) {
      if (this.overSource || this.view.hasFocus || this.view.state.field(definitionUI).modified) {
        this.toggleModifier(!blocked(this.view, event) && !event.altKey && !event.shiftKey && commandModifier(event, platform));
      }
    }

    toggleModifier(modified) {
      if (modified !== this.view.state.field(definitionUI).modified) {
        this.view.dispatch({ effects: setModified.of(modified) });
      }
    }

    update(update) {
      const invalidated = update.transactions.some(transaction => transaction.effects.some(effect => effect.is(invalidateDefinitionPreview)));
      if (invalidated || update.docChanged || update.selectionSet) {
        this.cancelHover();
        this.endRequest();
      }
      const modified = update.state.field(definitionUI).modified;
      if (modified && !update.view.compositionStarted) {
        const tokens = this.tokens();
        this.marks ??= Decoration.set(tokens.map(({ from, to }) => mark.range(from, to)));
        this.decorations = this.marks;
      } else {
        this.decorations = Decoration.none;
      }
    }

    press(event) {
      this.gesture = null;
      this.cancelHover();
      if (this.card?.contains(event.target)) return;
      this.dismiss();
      if (event.isPrimary === false || !mouseCommand(this.view, event, platform)) return;
      const point = this.point(event);
      const position = point && origin(this.view);
      if (position) this.gesture = { event, point, position, doc: this.view.state.doc };
    }

    selectionStyle(event) {
      const press = this.gesture;
      if (!press || !mouseCommand(this.view, event, platform) || moved(press.event, event)) return null;
      press.selecting = true;
      let start = press.point.pos;
      let original = this.view.state.selection;
      return {
        // CodeMirror runs the native drag lifecycle. A stationary modified press leaves the original caret in place.
        get: (current, _extend, multiple) => {
          press.dragged ||= moved(press.event, current);
          if (!press.dragged) return original;
          const { pos, assoc } = this.view.posAndSideAtCoords({ x: current.clientX, y: current.clientY }, false);
          const range = EditorSelection.range(start, pos, assoc);
          return multiple ? original.addRange(range) : EditorSelection.create([range]);
        },
        update(update) {
          if (update.docChanged) {
            start = update.changes.mapPos(start);
            original = original.map(update.changes);
          }
        },
      };
    }

    click(event) {
      const press = this.gesture;
      this.gesture = null;
      if (!press?.selecting || press.dragged || moved(press.event, event)) return false;
      if (press.doc === this.view.state.doc && mouseCommand(this.view, event, platform) &&
          this.point(event)?.token === press.point.token && visit(this.view, press.point.token, press.position) === true) return true;
      // If no definition handled the gesture, preserve cursor placement and let existing click handlers run.
      if (!this.view.compositionStarted) {
        const { pos, assoc } = this.view.posAndSideAtCoords({ x: event.clientX, y: event.clientY }, false);
        this.view.dispatch({ selection: EditorSelection.cursor(pos, assoc), userEvent: 'select.pointer' });
      }
      return false;
    }

    track(event) {
      if (event.pointerType === 'touch') return;
      this.overSource = this.view.contentDOM.contains(event.target);
      this.modifier(event);
      this.cancelHover();
      if (this.card?.contains(event.target)) return this.enter();
      if (this.request?.keyboard || this.card?.contains(this.document.activeElement)) return;
      if (!this.overSource || event.buttons || blocked(this.view, event)) return this.leave();
      if (this.request && this.point(event)?.token === this.request.token) return this.enter();
      this.leave();
      this.hoverTimer = this.window.setTimeout(() => {
        const hit = this.point(event, this.document.elementFromPoint(event.clientX, event.clientY));
        if (hit && !blocked(this.view)) void this.open(hit.token, hit.pos, false);
      }, hoverTime);
    }

    cancelHover() { this.window.clearTimeout(this.hoverTimer); }

    enter() { this.window.clearTimeout(this.closeTimer); }

    leave() {
      this.enter();
      if (!this.request || this.card?.contains(this.document.activeElement)) return;
      if (!this.card) return this.dismiss();
      this.closeTimer = this.window.setTimeout(() => {
        if (!this.card?.contains(this.document.activeElement)) this.dismiss();
      }, transferTime);
    }

    endRequest() {
      this.enter();
      this.request?.controller.abort();
      this.request = null;
    }

    dismiss(restoreFocus = false) {
      this.endRequest();
      if (this.view.state.field(definitionUI).peek) this.view.dispatch({ effects: setPeek.of(null) });
      if (restoreFocus) this.view.focus();
    }

    async open(token, position, keyboard) {
      this.dismiss();
      const request = { token, keyboard, controller: new AbortController() };
      this.request = request;
      try {
        const model = await preview(this.view, token, request.controller.signal);
        if (this.request !== request) return;
        if (!model || blocked(this.view)) return this.endRequest();
        this.view.dispatch({ effects: setPeek.of({
          pos: position,
          create: view => createCard(view, model, labels(), {
            focus: keyboard,
            mounted: card => { this.card = card; },
            activate: action => {
              if (this.request === request && !blocked(view) && action() === true) this.dismiss();
            },
            enter: () => { this.cancelHover(); this.enter(); },
            leave: () => this.leave(),
            dismiss: restoreFocus => { this.cancelHover(); this.dismiss(restoreFocus); },
          }),
        }) });
      } catch (error) {
        if (this.request === request) {
          this.endRequest();
          logException(this.view.state, error, 'definition preview');
        }
      }
    }

    keydown(event) {
      if (blocked(this.view, event)) return false;
      if (event.key === 'Escape' && (this.request || this.view.state.field(definitionUI).peek)) {
        this.cancelHover();
        this.dismiss(true);
        return true;
      }
      if (event.key !== 'Enter' || !event.shiftKey || event.altKey || !commandModifier(event, platform)) return false;
      const { main, ranges } = this.view.state.selection;
      if (!main.empty || ranges.length !== 1) return false;
      const tokens = this.tokens();
      const target = definitionTokenAt(tokens, main.head, 1) ?? definitionTokenAt(tokens, main.head, -1);
      if (!target) return false;
      this.cancelHover();
      if (!event.repeat) void this.open(target, main.head, true);
      return true;
    }

    destroy() {
      this.listeners.abort();
      this.cancelHover();
      this.endRequest();
    }
  }, {
    decorations: instance => instance.decorations,
    eventHandlers: {
      click(event) { return this.click(event); },
      keydown(event) { return this.keydown(event); },
      compositionstart() {
        this.cancelHover();
        this.dismiss();
        this.toggleModifier(false);
      },
    },
  });

  return [definitionUI, interaction, EditorView.mouseSelectionStyle.of((view, event) =>
    view.plugin(interaction)?.selectionStyle(event) ?? null)];
}
