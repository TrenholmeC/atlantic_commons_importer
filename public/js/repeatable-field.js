// Progressive enhancement: lets a user add (and remove) extra value slots
// for any repeatable property field, by cloning the <template data-pid="...">
// block next to each ".repeat-group[data-pid]" container.
//
// Without this script, the form still works: the server renders a couple
// of empty slots per repeatable property up front (see src/views/form.eta),
// so basic entry is possible via a plain form POST. This script is purely
// additive on top of that no-JS baseline.
(function () {
  'use strict';

  function addSlot(pid) {
    var group = document.querySelector('.repeat-group[data-pid="' + pid + '"]');
    var template = document.querySelector('template[data-pid="' + pid + '"]');
    if (!group || !template) return;

    var clone = template.content.cloneNode(true);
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
