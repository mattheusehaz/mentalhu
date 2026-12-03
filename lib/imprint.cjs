'use strict';

const { siteShell } = require('./site-shell.cjs');
const operator = require('./operator.cjs');

function renderImprint() {
  const body = '<main id="tartalom" class="shell imprint-main">'
    + '<nav class="imprint-breadcrumb" aria-label="Morzsanavigáció"><ol>'
    + '<li><a href="/">Főoldal</a></li><li aria-current="page">Impresszum</li>'
    + '</ol></nav>'
    + '<header class="imprint-heading"><h1>Impresszum</h1>'
    + '<p>A MENTÁL.hu üzemeltetője a '+operator.shortName+'</p></header>'
    + '<dl class="imprint-company-data">'
    + '<div><dt>Cégnév</dt><dd>'+operator.legalName+'</dd></div>'
    + '<div><dt>Főszerkesztő</dt><dd>'+operator.editorInChief+'</dd></div>'
    + '<div><dt>Székhely</dt><dd>'+operator.registeredOffice+'</dd></div>'
    + '<div><dt>Cégjegyzékszám</dt><dd>'+operator.registrationNumber+'</dd></div>'
    + '<div><dt>Adószám</dt><dd>'+operator.taxNumber+'</dd></div>'
    + '<div><dt>Az üzemeltető telefonszáma</dt><dd><a href="tel:'+operator.phoneHref+'">'+operator.phone+'</a></dd></div>'
    + '<div><dt>E-mail</dt><dd><a href="mailto:'+operator.supportEmail+'">'+operator.supportEmail+'</a></dd></div>'
    + '</dl></main>';

  return siteShell('Impresszum', body, {
    description: 'A MENTÁL.hu üzemeltetője a '+operator.shortName+' Cégadatok és elérhetőség.',
    canonical: '/impresszum',
    active: '',
    styles: ['/imprint.css?v=20261123']
  });
}

module.exports = { renderImprint };
