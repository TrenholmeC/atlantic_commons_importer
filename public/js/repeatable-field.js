// Progressive enhancement: lets a user add (and remove) extra value slots
// for any repeatable property field, by cloning the <template data-pid="...">
// block next to each ".repeat-group[data-pid]" container.
//
// Without this script, the form still works: the server renders a couple
// of empty slots per repeatable property up front (see src/views/form.eta),
// so basic entry is possible via a plain form POST. This script is purely
// additive on top of that no-JS baseline.
//
// A repeatable field that's also qualified and/or inline-creatable
// (docs/web-form.md "Repeatable *and* qualified properties") needs each
// cloned row to carry its own index (`properties[P32][2][value]`, not a
// plain `properties[P32][]`) — the clone's `name`/`data-pid` attributes
// contain the literal placeholder `__IDX__` wherever that index belongs,
// substituted here for the group's next free index (tracked via
// `data-next-index` on the `.repeat-group`, set initially by the server).
// Groups that don't use the placeholder (every repeat-group before this
// feature existed) are cloned verbatim, exactly as before.
(function () {
  'use strict';

  var IDX_PLACEHOLDER = '__IDX__';

  function substituteIndex(root, index) {
    var elements = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < elements.length; i++) {
      var attrs = elements[i].attributes;
      for (var j = 0; j < attrs.length; j++) {
        if (attrs[j].value.indexOf(IDX_PLACEHOLDER) !== -1) {
          attrs[j].value = attrs[j].value.split(IDX_PLACEHOLDER).join(String(index));
        }
      }
    }
  }

  function containsPlaceholder(root) {
    var elements = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < elements.length; i++) {
      var attrs = elements[i].attributes;
      for (var j = 0; j < attrs.length; j++) {
        if (attrs[j].value.indexOf(IDX_PLACEHOLDER) !== -1) return true;
      }
    }
    return false;
  }

  function addSlot(pid) {
    var group = document.querySelector('.repeat-group[data-pid="' + pid + '"]');
    var template = document.querySelector('template[data-pid="' + pid + '"]');
    if (!group || !template) return;

    var clone = template.content.cloneNode(true);
    if (containsPlaceholder(clone)) {
      var nextIndex = parseInt(group.getAttribute('data-next-index'), 10);
      if (isNaN(nextIndex)) nextIndex = 0;
      substituteIndex(clone, nextIndex);
      group.setAttribute('data-next-index', String(nextIndex + 1));
    }
    group.appendChild(clone);
  }

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;

    var addBtn = target.closest('.add-value-btn');
    if (addBtn) {
      event.preventDefault();
      var pid = addBtn.getAttribute('data-pid');
      if (pid) addSlot(pid);
      return;
    }

    var removeBtn = target.closest('.remove-value-btn');
    if (removeBtn) {
      event.preventDefault();
      var row = removeBtn.closest('.value-row');
      if (row && row.parentElement) {
        row.parentElement.removeChild(row);
      }
    }
  });
})();
