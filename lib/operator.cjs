'use strict';

// The owner confirmed the MENTÁL.hu transfer to Technokrats Kft. and the tax
// number on 2026-12-03. Registration/address match the existing company record.
// An operator change does not create a new support mailbox: use the established
// MENTÁL.hu contact until the owner supplies a replacement address.
const operator = Object.freeze({
  shortName: 'Technokrats Kft.',
  legalName: 'Technokrats Korlátolt Felelősségű Társaság',
  registeredOffice: '1054 Budapest, Szabadság tér 7. II. em. 1.',
  registrationNumber: '01-09-908333',
  taxNumber: '14536472-2-41',
  supportEmail: 'info@proptechdigital.com',
  phone: '+36 20 424 8888',
  phoneHref: '+36204248888',
  editorInChief: 'Badenszki Erika',
  revision: 'technokrats-20261203',
  newsletterConsent: 'Kifejezetten hozzájárulok, hogy a Technokrats Kft. a nevem, az e-mail-címem és a választott témáim alapján személyre szabott MENTÁL.hu-hírlevelet küldjön. Tudomásul veszem, hogy a témaválasztás egészséggel kapcsolatos érdeklődésre is utalhat; hozzájárulásomat bármikor visszavonhatom.'
});

module.exports = operator;
