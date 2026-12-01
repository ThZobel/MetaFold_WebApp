/**
 * MetaFold Mobile Terminal v5 - Dynamic Integrations & Server Capability Discovery
 */

import { ref, computed, watch } from 'https://unpkg.com/vue@3/dist/vue.esm-browser.prod.js';
import { load, save } from '../utils/helpers.js';

export const MASTER_INTEGRATIONS_CATALOG = [
  {
    id: 'elabftw',
    name: 'elabFTW',
    icon: '🧪',
    descKey: 'integrations.elabftwDesc',
    desc: 'Elektronisches Laborbuch'
  },
  {
    id: 'omero',
    name: 'OMERO',
    icon: '🔬',
    descKey: 'integrations.omeroDesc',
    desc: 'Bilddatenmanagement (direkt ohne Proxy)'
  },
  {
    id: 'local_storage',
    name: 'Local Storage',
    icon: '💾',
    descKey: 'integrations.local_storageDesc',
    desc: 'Netzlaufwerk-Ordner, JSON & README.html'
  },
  {
    id: 'rspace',
    name: 'RSpace',
    icon: '📓',
    descKey: 'integrations.rspaceDesc',
    desc: 'Elektronisches Laborbuch'
  },
  {
    id: 'llm',
    name: 'AI / LLM Assist',
    icon: '✨',
    descKey: 'integrations.llmDesc',
    desc: 'KI-gestützte Informationsextraktion'
  }
];

export function createIntegrations({ tr, flash }) {
  const enabledIntegrations = ref(load('metafold_v5_integrations', ['elabftw', 'omero', 'local_storage']));
  watch(enabledIntegrations, (v) => save('metafold_v5_integrations', v), { deep: true });

  const serverCapabilities = ref(load('metafold_server_capabilities', null));
  const isDiscovering = ref(false);

  const applyCapabilities = (modulesList, serverName = 'MetaFold v5 n8n Hub') => {
    if (!Array.isArray(modulesList) || modulesList.length === 0) return;
    serverCapabilities.value = {
      updatedAt: new Date().toISOString(),
      serverName: serverName || 'MetaFold v5 n8n Hub',
      modules: modulesList
    };
    save('metafold_server_capabilities', serverCapabilities.value);
  };

  const availableIntegrations = computed(() => {
    if (serverCapabilities.value && Array.isArray(serverCapabilities.value.modules) && serverCapabilities.value.modules.length > 0) {
      const allowedIds = serverCapabilities.value.modules.map(m => typeof m === 'string' ? m.toLowerCase() : m.id?.toLowerCase());
      return MASTER_INTEGRATIONS_CATALOG.filter(item => allowedIds.includes(item.id.toLowerCase()));
    }
    return MASTER_INTEGRATIONS_CATALOG;
  });

  // Only data-sink integrations (exclude 'llm' from Step 4 target checkboxes)
  const activeIntegrations = computed(() => {
    return availableIntegrations.value.filter(i => i.id !== 'llm' && enabledIntegrations.value.includes(i.id));
  });

  const integrationChoice = ref({});
  const integrationOn = (id) => {
    if (!activeIntegrations.value.some(i => i.id === id)) return false;
    return integrationChoice.value[id] !== false;
  };

  const discoverServerCapabilities = async (webhookUrl) => {
    if (!webhookUrl || !webhookUrl.trim()) return null;
    isDiscovering.value = true;
    try {
      const res = await fetch(webhookUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'discover_capabilities',
          client: 'MetaFold Mobile Terminal v5'
        })
      });

      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json().catch(() => null);

      if (data && (data.capabilities || data.integrations || data.modules)) {
        const modulesList = data.capabilities || data.integrations || data.modules;
        applyCapabilities(modulesList, data.server_name);
        flash(`✓ ${availableIntegrations.value.length} n8n-Module vom Server erkannt.`);
        return serverCapabilities.value;
      }
    } catch (err) {
      console.info('n8n capability discovery fallback to master catalog:', err.message);
      flash('Server-Abfrage fehlgeschlagen: ' + err.message, false);
    } finally {
      isDiscovering.value = false;
    }
    return null;
  };

  const resetToDefaultCatalog = () => {
    serverCapabilities.value = null;
    localStorage.removeItem('metafold_server_capabilities');
    flash('Standardkatalog wiederhergestellt.');
  };

  return {
    MASTER_INTEGRATIONS_CATALOG,
    availableIntegrations,
    activeIntegrations,
    enabledIntegrations,
    integrationChoice,
    integrationOn,
    serverCapabilities,
    isDiscovering,
    applyCapabilities,
    discoverServerCapabilities,
    resetToDefaultCatalog
  };
}
