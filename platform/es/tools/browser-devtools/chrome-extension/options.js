// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { hostPermission, siteKey, sitePrefix } from './sites.js';

const form = document.querySelector('#site-form');
const fields = document.querySelector('#site-fields');
const domainInput = document.querySelector('#domain');
const appInput = document.querySelector('#app-id');
const keyInput = document.querySelector('#api-key');
const entityInput = document.querySelector('#entity-id');
const cancel = document.querySelector('#cancel');
const status = document.querySelector('#status');
const sites = document.querySelector('#sites');
const empty = document.querySelector('#empty');
const template = document.querySelector('#site-row');
const siteSettingsLock = 'try-bitdrift-site-settings';
let editingDomain;

function domainFromInput(value) {
  const domain = value.trim().replace(/\.$/, '');
  if (!domain || /[\s/:*?#@\\%]/.test(domain)) return;

  try {
    const { hostname } = new URL(`https://${domain}`);
    if (
      hostname
        .split('.')
        .every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
    ) {
      return hostname;
    }
  } catch {
    return undefined;
  }
}

function resetForm() {
  form.reset();
  editingDomain = undefined;
  cancel.hidden = true;
}

async function revokeAccess(domain) {
  const permission = hostPermission(domain);
  try {
    await chrome.permissions.remove(permission);
    return !(await chrome.permissions.contains(permission));
  } catch {
    return false;
  }
}

async function saveSite(domain, originalDomain, site) {
  return navigator.locks.request(siteSettingsLock, async () => {
    const key = siteKey(domain);
    if (originalDomain !== undefined) {
      const originalKey = siteKey(originalDomain);
      const stored = await chrome.storage.local.get([originalKey, key]);
      if (!stored[originalKey]) {
        return {
          error: `${originalDomain} was removed. Cancel the edit to add a new site.`,
        };
      }
      if (originalKey !== key) {
        if (stored[key]) {
          return {
            error: `${domain} already has a saved configuration. Choose a different domain or edit that site.`,
          };
        }

        // Switch both hostnames in one write so navigation never picks up both configurations.
        await chrome.storage.local.set({ [key]: site, [originalKey]: null });
        await chrome.storage.local.remove(originalKey).catch(() => {});
        return { previousAccessRevoked: await revokeAccess(originalDomain) };
      }
    }
    await chrome.storage.local.set({ [key]: site });
    return {};
  });
}

async function renderSites() {
  const stored = await chrome.storage.local.get(null);
  const keys = Object.keys(stored)
    .filter((key) => key.startsWith(sitePrefix) && stored[key])
    .sort();
  const rows = keys.map((key) => {
    const domain = key.slice(sitePrefix.length);
    const site = stored[key];
    const row = template.content.cloneNode(true);
    row.querySelector('strong').textContent = domain;
    row.querySelector('span').textContent = site.appId;
    const edit = row.querySelector('[data-action="edit"]');
    const remove = row.querySelector('[data-action="remove"]');
    edit.setAttribute('aria-label', `Edit ${domain}`);
    remove.setAttribute('aria-label', `Remove ${domain}`);
    edit.addEventListener('click', () => {
      if (fields.disabled) return;
      editingDomain = domain;
      domainInput.value = domain;
      appInput.value = site.appId;
      keyInput.value = site.apiKey;
      entityInput.value = site.entityId ?? '';
      cancel.hidden = false;
      domainInput.focus();
    });
    remove.addEventListener('click', async () => {
      if (fields.disabled) return;
      fields.disabled = true;
      remove.disabled = true;
      try {
        const accessRevoked = await navigator.locks.request(
          siteSettingsLock,
          async () => {
            await chrome.storage.local.remove(key);
            return revokeAccess(domain);
          },
        );
        if (editingDomain === domain) resetForm();
        await renderSites();
        status.textContent = accessRevoked
          ? `Removed ${domain}. Reload open tabs to end capture.`
          : `Removed ${domain}. Site access can be revoked in Chrome’s extension settings.`;
      } catch {
        status.textContent = `Could not remove ${domain}.`;
      } finally {
        fields.disabled = false;
        remove.disabled = false;
      }
    });
    return row;
  });
  sites.replaceChildren(...rows);
  empty.hidden = rows.length !== 0;
}

cancel.addEventListener('click', resetForm);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (fields.disabled) return;
  const originalDomain = editingDomain;
  const domain = domainFromInput(domainInput.value);
  const appId = appInput.value.trim();
  const apiKey = keyInput.value.trim();
  const entityId = entityInput.value.trim();

  if (!domain || !appId || !apiKey) {
    status.textContent =
      'Enter a domain without a URL or port, an app ID, and a Web SDK key.';
    return;
  }

  fields.disabled = true;
  status.textContent = `Waiting for Chrome to grant access to ${domain}.`;
  try {
    if (!(await chrome.permissions.request(hostPermission(domain)))) {
      status.textContent = `Allow access to ${domain} to save this site.`;
      return;
    }
    const { error, previousAccessRevoked } = await saveSite(
      domain,
      originalDomain,
      {
        appId,
        apiKey,
        entityId,
      },
    );
    if (error) {
      status.textContent = error;
      return;
    }
    resetForm();
    await renderSites();
    status.textContent =
      previousAccessRevoked === false
        ? `Saved ${domain}. Access to ${originalDomain} can be revoked in Chrome’s extension settings.`
        : `Saved ${domain}. Open or reload the site to start capture.`;
  } catch {
    status.textContent = `Could not save ${domain}.`;
  } finally {
    fields.disabled = false;
  }
});

renderSites().catch(() => {
  status.textContent = 'Could not load saved sites.';
});
