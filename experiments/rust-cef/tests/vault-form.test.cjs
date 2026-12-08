const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/vault_integration.rs'), 'utf8');
const script = source.match(/const FORM: &str = r#"([\s\S]*?)"#;/)[1];

function fixture() {
  const formOwner = {};
  const top = [];
  const events = [];
  const offers = [];
  const listeners = new Map();
  class EventTarget {
    addEventListener(type, callback) { listeners.set(type, callback); }
    dispatchEvent(event) { events.push(event.type); }
  }
  class Element extends EventTarget {
    matches() { return !this.blocked; }
    getClientRects() { return this.hidden ? [] : [{}]; }
  }
  class HTMLInputElement extends Element {
    constructor(kind, text, owner = formOwner) {
      super();
      Object.assign(this, { kind, text, owner });
    }
    get type() { return this.kind; }
    get autocomplete() { return this.hint || ''; }
    get form() { return this.owner; }
    get disabled() { return !!this.blocked; }
    get readOnly() { return !!this.locked; }
    get value() { return this.text; }
    set value(value) { this.text = value; }
  }
  class NodeList {
    constructor(elements) { this.elements = elements; }
    get length() { return this.elements.length; }
    item(index) { return this.elements[index]; }
  }
  class Document {
    querySelectorAll(selector) {
      return new NodeList(selector === 'input' ? top : top.filter(el => el.kind === 'password'));
    }
  }
  class CSSStyleDeclaration {
    constructor(visibility) { this.visibility = visibility; }
    getPropertyValue() { return this.visibility; }
  }
  class Event {
    constructor(type, target, trusted) { Object.assign(this, { type, owner: target, trusted }); }
    get target() { return this.owner; }
  }
  class UserActivation {
    get isActive() { return this.active; }
  }
  const document = new Document();
  const activation = new UserActivation();
  activation.active = true;
  const navigator = { userActivation: activation };
  const window = { getComputedStyle: el => new CSSStyleDeclaration(el.visibility || 'visible') };
  const handle = vm.runInNewContext(script, {
    document, window, Document, NodeList, Element, HTMLInputElement, CSSStyleDeclaration,
    EventTarget, Event, UserActivation, navigator,
  })( (...args) => offers.push(args));
  const user = new HTMLInputElement('text', 'fixture-user');
  const password = new HTMLInputElement('password', 'fixture-password');
  top.push(user, password);
  handle('on');
  offers.length = 0;
  const submit = (owner = formOwner, trusted = true) => {
    const event = new Event('submit', owner, trusted);
    Object.defineProperty(event, 'isTrusted', { value: trusted });
    listeners.get('submit')?.(event);
  };
  return { handle, top, user, password, events, offers, submit, activation, HTMLInputElement, Document };
}

test('manual fill uses the original native methods and never selects another document', () => {
  const { handle, user, password, events, HTMLInputElement, Document } = fixture();
  const otherDocument = new HTMLInputElement('password', '');
  Document.prototype.querySelectorAll = () => { throw new Error('page override'); };
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    set(value) { otherDocument.text = value; },
  });
  assert.deepEqual(Array.from(handle()), ['fixture-user', 'fixture-password']);
  handle('saved-user', 'saved-password');
  assert.equal(user.text, 'saved-user');
  assert.equal(password.text, 'saved-password');
  assert.equal(otherDocument.text, '');
  assert.deepEqual(events, ['input', 'change', 'input', 'change']);
});

test('submit selects the single visible password in the submitted form', () => {
  const { top, submit, handle, offers, password, HTMLInputElement } = fixture();
  const other = new HTMLInputElement('password', 'another form', {});
  const hidden = new HTMLInputElement('password', 'unused');
  hidden.hidden = true;
  top.push(other, hidden);
  submit();
  assert.deepEqual(offers, [['fixture-user', 'fixture-password']]);
  handle('replacement', 'replacement');
  assert.equal(password.text, 'fixture-password');
  assert.equal(other.text, 'another form');
});

test('capture and fill refuse ambiguous, hidden, new-password and oversized fields', () => {
  const { handle, top, password, HTMLInputElement } = fixture();
  top.push(new HTMLInputElement('password', 'second'));
  assert.equal(handle(), undefined);
  handle('saved-user', 'saved-password');
  assert.equal(password.text, 'fixture-password');
  top.pop();
  password.visibility = 'hidden';
  assert.equal(handle(), undefined);
  password.visibility = 'visible';
  password.hint = 'new-password';
  assert.equal(handle(), undefined);
  password.hint = 'current-password';
  password.text = 'a'.repeat(1025);
  assert.equal(handle(), undefined);
});


test('only a trusted, user-activated submit of the matching form offers the submitted values', () => {
  const { submit, offers, activation, password } = fixture();
  submit(undefined, false);
  submit({});
  activation.active = false;
  submit();
  activation.active = true;
  assert.deepEqual(offers, []);
  submit();
  password.text = 'changed-after-submit';
  assert.deepEqual(offers, [['fixture-user', 'fixture-password']]);
});

test('submit refuses empty, invalid, hidden and ambiguous credentials', () => {
  const { submit, offers, password, top, HTMLInputElement } = fixture();
  for (const value of ['', 'a'.repeat(1025), 'fixture\npassword']) {
    password.text = value;
    submit();
  }
  password.text = 'fixture-password';
  password.hidden = true;
  submit();
  password.hidden = false;
  top.push(new HTMLInputElement('password', 'second'));
  submit();
  assert.deepEqual(offers, []);
});

test('disabled capture reads no submitted secret; Never still permits explicit fill', () => {
  const { handle, submit, offers, events, password } = fixture();
  handle('off');
  offers.length = 0;
  submit();
  handle('u','ignored');
  assert.equal(handle(), undefined);
  assert.deepEqual(offers, []);
  assert.deepEqual(events, []);
  handle('fill');
  offers.length = 0;
  submit();
  assert.equal(handle(), undefined);
  assert.deepEqual(offers, []);
  handle('u','saved');
  assert.equal(password.text,'saved');
});
