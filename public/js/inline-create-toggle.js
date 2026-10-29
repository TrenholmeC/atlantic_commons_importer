// Progressive enhancement for an `allowInlineCreation` field's "Existing
// item" / "Create new" radio toggle (docs/web-form.md "Inline item
// creation"): without this script both the existing-item input and the
// create-new sub-form stay visible — the server never renders a `hidden`
// attribute on either, and `formPayload.ts` normalizes whichever one the
// user actually filled in. With JS, this script hides whichever section
// the currently-checked radio doesn't match, for every such toggle on the
// page (including ones cloned later by public/js/repeatable-field.js, via
// event delegation).
(function () {
  'use strict';

  function findInlineCreateForm(row) {
    var next = row.nextElementSibling;
    return next && next.getAttribute('data-role') === 'inline-create-form' ? next : null;
  }

  function applyToggle(radio) {
    var row = radio.closest('.value-row');
    if (!row) return;
    var createForm = findInlineCreateForm(row);
    if (!createForm) return;

    var checked = row.querySelector('input[data-role="inline-create-radio"]:checked');
    var mode = checked ? checked.value : 'existing';
    if (mode === 'create') {
      createForm.removeAttribute('hidden');
    } else {
      createForm.setAttribute('hidden', '');
    }
  }

  document.addEventListener('change', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches && target.matches('input[data-role="inline-create-radio"]')) {
      applyToggle(target);
    }
  });

  var checkedRadios = document.querySelectorAll('input[data-role="inline-create-radio"]:checked');
  for (var i = 0; i < checkedRadios.length; i++) {
    applyToggle(checkedRadios[i]);
  }
})();
