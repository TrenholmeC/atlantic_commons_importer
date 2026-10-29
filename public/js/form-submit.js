// Progressive enhancement: when JS is available, intercept the item form's
// submit, serialize it into the same JSON shape documented in DESIGN.md §8
// ("Request payload shape" for POST /api/items — every property value is
// always an array), and POST it directly to /api/items via fetch.
//
// Without this script, the <form> falls back to a plain POST to this app's
// own /items/new/:schemaId route, which builds the identical JSON payload
// server-side and forwards it to /api/items itself (see
// src/routes/web/formRoutes.ts). Both paths produce the same payload shape.
(function () {
  'use strict';

  var form = document.getElementById('item-form');
  if (!form) return;

  // Parses a bracket-notation form field name, e.g.:
  //   "labels[en]"          -> { segments: ["labels", "en"], isArray: false }
  //   "properties[P33][]"   -> { segments: ["properties", "P33"], isArray: true }
  function parseKey(key) {
    var match = key.match(/^([^[\]]+)((?:\[[^\]]*\])*)$/);
    if (!match) return { segments: [key], isArray: false };
    var segments = [match[1]];
    var isArray = false;
    var bracketRe = /\[([^\]]*)\]/g;
    var bracketMatch;
    while ((bracketMatch = bracketRe.exec(match[2]))) {
      if (bracketMatch[1] === '') {
        isArray = true;
      } else {
        segments.push(bracketMatch[1]);
      }
    }
    return { segments: segments, isArray: isArray };
  }

  function setNested(root, segments, isArray, value) {
    var node = root;
    for (var i = 0; i < segments.length - 1; i++) {
      var seg = segments[i];
      if (typeof node[seg] !== 'object' || node[seg] === null) node[seg] = {};
      node = node[seg];
    }
    var last = segments[segments.length - 1];
    if (isArray) {
      if (!Array.isArray(node[last])) node[last] = [];
      node[last].push(value);
    } else {
      node[last] = value;
    }
  }

  // qs (used server-side for the no-JS path) treats a purely-numeric
  // bracket segment as an array index, e.g. "properties[P33][0][value]"
  // parses to properties.P33 being an array, not an object keyed "0". Our
  // own setNested builds plain objects for every segment, so this walks
  // the result afterward and promotes any {"0": ..., "1": ...} run of
  // consecutive numeric keys into a real array, to match qs exactly (see
  // docs/web-form.md — the two implementations are intentionally parallel).
  function arrayifyNumericKeys(value) {
    if (Array.isArray(value)) {
      return value.map(arrayifyNumericKeys);
    }
    if (value && typeof value === 'object') {
      var keys = Object.keys(value);
      var isIndexSequence =
        keys.length > 0 &&
        keys.every(function (k, i) {
          return k === String(i);
        });
      if (isIndexSequence) {
        return keys.map(function (k) {
          return arrayifyNumericKeys(value[k]);
        });
      }
      var out = {};
      keys.forEach(function (k) {
        out[k] = arrayifyNumericKeys(value[k]);
      });
      return out;
    }
    return value;
  }

  function formDataToObject(formData) {
    var obj = {};
    formData.forEach(function (value, key) {
      if (key === '_csrf') return; // only needed for the no-JS fallback route
      var parsed = parseKey(key);
      setNested(obj, parsed.segments, parsed.isArray, typeof value === 'string' ? value : value.name);
    });
    return arrayifyNumericKeys(obj);
  }

  function normalizeValues(raw) {
    if (raw === undefined || raw === null) return [];
    var arr = Array.isArray(raw) ? raw : [raw];
    return arr
      .filter(function (v) {
        return !(typeof v === 'string' && v.trim().length === 0);
      })
      .map(function (v) {
        return typeof v === 'string' ? v.trim() : v;
      });
  }

  // Mirrors formPayload.ts's isWrapperObject(): "create" alone isn't enough
  // to mean "this is our row wrapper" — a bare { create: {...} } can
  // legitimately appear as a value in its own right. The form always
  // submits its existing-item "value" input alongside "create", even in
  // create-mode, so only that combination is unambiguous.
  function isWrapperObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    return 'qualifiers' in value || ('create' in value && 'value' in value);
  }

  function normalizeLangMap(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(function (lang) {
      var v = raw[lang];
      if (typeof v === 'string' && v.trim().length > 0) out[lang] = v.trim();
    });
    return out;
  }

  // Mirrors formPayload.ts's normalizeInlineCreate(): recognizes an
  // allowInlineCreation field's inline-create sub-form (docs/web-form.md
  // "Inline item creation") and, if it has a label, builds the
  // { create: {...} } value the resolver already recognizes; otherwise
  // returns undefined so the caller falls back to the row's plain value.
  function normalizeInlineCreate(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;

    var labels = normalizeLangMap(raw.labels);
    if (Object.keys(labels).length === 0) return undefined;

    var descriptions = normalizeLangMap(raw.descriptions);
    var properties = {};
    if (raw.properties && typeof raw.properties === 'object') {
      Object.keys(raw.properties).forEach(function (pid) {
        // A nested property can itself be qualified (e.g. song's own "part
        // of" when creating a song inline under an album), so it needs the
        // same { value, qualifiers } unwrapping/collapsing
        // normalizePropertyValues() does for a top-level property.
        var cleaned = normalizePropertyValues(raw.properties[pid]);
        if (cleaned.length > 0) properties[pid] = cleaned;
      });
    }

    var create = { labels: labels };
    if (Object.keys(descriptions).length > 0) create.descriptions = descriptions;
    if (Object.keys(properties).length > 0) create.properties = properties;
    return { create: create };
  }

  // Mirrors formPayload.ts's normalizePropertyValues(): recognizes the
  // qualified-value wrapper { value, qualifiers } (DESIGN.md §4/§6),
  // cleaning the wrapped value and each qualifier's own values the same
  // way a bare value would be, and collapsing to a bare value if every
  // qualifier ends up empty. A wrapper's "create" key (see
  // normalizeInlineCreate above) takes priority over its plain "value"
  // when it has a usable label.
  function normalizePropertyValues(raw) {
    if (raw === undefined || raw === null) return [];
    var arr = Array.isArray(raw) ? raw : [raw];
    var out = [];
    arr.forEach(function (entry) {
      if (!isWrapperObject(entry)) {
        if (typeof entry === 'string') {
          var trimmed = entry.trim();
          if (trimmed.length > 0) out.push(trimmed);
        } else {
          out.push(entry);
        }
        return;
      }

      var inlineCreate = normalizeInlineCreate(entry.create);
      var value;
      if (inlineCreate) {
        value = inlineCreate;
      } else {
        var trimmedValue = typeof entry.value === 'string' ? entry.value.trim() : entry.value;
        if (typeof trimmedValue === 'string' && trimmedValue.length === 0) return;
        value = trimmedValue;
      }

      var qualifiers = {};
      if (entry.qualifiers && typeof entry.qualifiers === 'object') {
        Object.keys(entry.qualifiers).forEach(function (qpid) {
          var cleaned = normalizeValues(entry.qualifiers[qpid]);
          if (cleaned.length > 0) qualifiers[qpid] = cleaned;
        });
      }

      out.push(Object.keys(qualifiers).length > 0 ? { value: value, qualifiers: qualifiers } : value);
    });
    return out;
  }

  function buildPayload() {
    var formData = new FormData(form);
    var obj = formDataToObject(formData);
    var payload = {
      schema: form.getAttribute('data-schema-id'),
      labels: normalizeLangMap(obj.labels),
      descriptions: normalizeLangMap(obj.descriptions),
      properties: {},
    };
    var rawProperties = obj.properties || {};
    Object.keys(rawProperties).forEach(function (pid) {
      payload.properties[pid] = normalizePropertyValues(rawProperties[pid]);
    });
    return payload;
  }

  function showResult(ok, status, payload, body) {
    var el = document.getElementById('js-result');
    if (!el) {
      el = document.createElement('div');
      el.id = 'js-result';
      form.insertAdjacentElement('afterend', el);
    }
    el.innerHTML =
      '<h2 class="' + (ok ? 'ok' : 'error') + '">' +
      (ok ? 'Submitted' : 'Submission failed') +
      ' (HTTP ' + status + ')</h2>' +
      '<h3>Payload sent to /api/items</h3><pre></pre>' +
      '<h3>Response</h3><pre></pre>';
    var pres = el.querySelectorAll('pre');
    pres[0].textContent = JSON.stringify(payload, null, 2);
    pres[1].textContent = JSON.stringify(body, null, 2);
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var payload = buildPayload();

    fetch('/api/items', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (body) {
            return { ok: res.ok, status: res.status, body: body };
          });
      })
      .then(function (result) {
        showResult(result.ok, result.status, payload, result.body);
      })
      .catch(function (err) {
        showResult(false, 0, payload, { error: String(err && err.message ? err.message : err) });
      });
  });
})();
