import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight, Backpack, Check, ChevronRight, Clock3, Eye, EyeOff, Flag, MapPin, Move, PanelLeftClose, PanelRightClose,
  PanelsLeftBottom, PanelsRightBottom, Plus, RefreshCw, RotateCcw, Settings2, X
} from 'lucide-react';
import SearchableSelect from '../../components/ui/SearchableSelect';
import Modal from '../../components/ui/Modal';
import Checkbox from '../../components/ui/Checkbox';
import Button from '../../components/ui/Button';
import IconButton from '../../components/ui/IconButton';
import PanelResizeHandle from '../../components/ui/PanelResizeHandle';
import { Menu, MenuItem, MenuSeparator } from '../../components/ui/Menu';
import { CENTER_MIN, ROLEPLAY_BLOCKS, blocksOfTab, panelSide, roleplayBlock } from '../layout/layout-model';
import { DAYLIGHT, daylightPhase } from './daylight';
import {
  moveBlock, resetRoleplayBlocks, resetRoleplayLayout, setBlock, setPanelSide, stepBlock, useLayout
} from '../layout/layout-store';
import { usePanelWidth } from '../layout/usePanelWidth';
import { BLOCK_DRAG_TYPE, LayoutBlock } from './RoleplayLayoutBlock';
import { locationPresenceOptions, meta } from '../worldbuild/worldbuildConfig';
import { locationSizeLabel } from '../../../shared/location-sizes';
import WorldDateInput from '../worldbuild/WorldDateInput';
import { PortraitContext, usePortraits } from '../worldbuild/portraits';
import {
  CastGroup, CastRow, InventoryTab, LocationHero, PanelClock, PanelTabs, PlayerCard, RoleplayRail, RoleplayStatus, SectionHead
} from './RoleplayPanelParts';
import { conditionChangeItems, describeConditionChange, describeSkillChange, describeTimeResourceChanges, kindOf, skillChangeItems, startingProfileText } from './changeKinds';
import ConditionChips from './ConditionChips';
import KindChip, { KindIcon } from './KindChip';
import { describeChange } from '../configuration/roleplay/NarrativeStateSection';
import { describeSpanCheck } from '../chat/frame-format';
import SEEDED_BY from '../../../shared/seed-provenance.json';
import { openConfigurationSection } from '../configuration/open-section';
import { appFileUrl } from '../../../shared/app-file-url';

const EMPTY_SCENE = {
  locationId: null,
  participantIds: [],
  possibleObserverIds: [],
  nearbyIds: [],
  objectIds: []
};

const RECENT_TURN_LIMIT = 5;
const blockLabel = id => ROLEPLAY_BLOCKS.find(block => block.id === id)?.label || id;
const blockTab = id => ROLEPLAY_BLOCKS.find(block => block.id === id)?.tab;
const EMPTY_VITALS = { resources: new Map(), progress: null };

function RoleplayQuickPanel({
  workspaceId,
  api,
  showToast,
  onOpenConfiguration,
  onBackgroundChange,
  onCollapsedChange,
  onPlayerChange,
  onNamesChange,
  narrativeStateProcessing = false,
  initialCollapsed = false,
  visible = true
}) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [tab, setTab] = useState('scene');
  const [settings, setSettings] = useState({});
  const [scene, setScene] = useState(EMPTY_SCENE);
  const [calendar, setCalendar] = useState(null);
  const [clock, setClock] = useState(null);
  const [clockDraft, setClockDraft] = useState(null);
  const [editingClock, setEditingClock] = useState(false);
  const [entities, setEntities] = useState([]);
  const [proposedEntities, setProposedEntities] = useState([]);
  const [moveDraft, setMoveDraft] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [definitions, setDefinitions] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [vitals, setVitals] = useState(EMPTY_VITALS);
  const [background, setBackground] = useState(null);
  const [addingCharacter, setAddingCharacter] = useState(false);
  const [transfer, setTransfer] = useState(null);
  const [showAllTurns, setShowAllTurns] = useState(false);
  const [recentTurns, setRecentTurns] = useState([]);
  const [expandedTurnId, setExpandedTurnId] = useState(null);
  const [resolvingChangeId, setResolvingChangeId] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [conditions, setConditions] = useState({ enabled: false, catalog: [], active: [] });
  const [closingScene, setClosingScene] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [conditionEditorId, setConditionEditorId] = useState(null);
  const recentChangesRef = useRef(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const backgroundInputRef = useRef(null);
  const refreshFrameRef = useRef(null);
  const wasVisibleRef = useRef(visible);
  const layout = useLayout();
  const side = panelSide(layout, 'roleplay');
  const { width: panelWidth, handle: resizeHandle } = usePanelWidth('roleplay', { side, centerMin: CENTER_MIN.chat });
  const [editingLayout, setEditingLayout] = useState(false);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutMenuRef = useRef(null);
  const [blockDrag, setBlockDrag] = useState(null); // { id, overId, after } while a block is dragged
  const [pendingTurn, setPendingTurn] = useState(null);
  const [readingTurn, setReadingTurn] = useState(false);

  const load = useCallback(async () => {
    const configurationPromise = api.getRoleplayConfiguration(workspaceId);
    const inventoryPromise = configurationPromise.then(configuration => {
      const playerEntityId = configuration?.settings?.playerEntityId;
      return playerEntityId ? api.getRoleplayInventory(workspaceId, playerEntityId) : null;
    });
    const backgroundPromise = configurationPromise.then(configuration => {
      const locationId = configuration?.scene?.locationId;
      return locationId ? api.getRoleplayLocationBackground(workspaceId, locationId) : null;
    });
    // The player shows every resource and their progression; others only their first resource.
    const vitalsPromise = configurationPromise.then(async configuration => {
      const playerEntityId = configuration?.settings?.playerEntityId;
      const present = configuration?.scene
        ? [...new Set([...(configuration.scene.participantIds || []), ...(configuration.scene.possibleObserverIds || []), ...(configuration.scene.nearbyIds || [])])]
        : [];
      const ids = [...new Set([playerEntityId, ...present].filter(Boolean))];
      const [resourceResults, progressResult] = await Promise.all([
        Promise.all(ids.map(id => api.getRoleplayEntityResources(workspaceId, id).catch(() => null))),
        playerEntityId ? api.getRoleplayEntityProgress?.(workspaceId, playerEntityId).catch(() => null) : null
      ]);
      return {
        resources: new Map(ids.map((id, index) => [id, resourceResults[index]?.success ? resourceResults[index].resources || [] : []])),
        progress: progressResult?.success ? progressResult.progress : null
      };
    });
    const [configuration, worldbuild, templateResult, inventoryResult, backgroundResult, vitalsResult] = await Promise.all([
      configurationPromise,
      api.listEntities(workspaceId),
      api.listWorldbuildEntityTemplates?.(workspaceId),
      inventoryPromise,
      backgroundPromise,
      vitalsPromise
    ]);
    if (!configuration?.success) throw new Error(configuration?.error || 'Could not load Roleplay state.');
    const nextSettings = configuration.settings || {};
    const nextScene = configuration.scene || EMPTY_SCENE;
    const allEntities = worldbuild?.entities || worldbuild || [];
    const nextEntities = allEntities.filter(entity => entity.status !== 'proposed');
    setSettings(nextSettings);
    setScene({ ...EMPTY_SCENE, ...nextScene });
    setCalendar(configuration.calendar || null);
    setClock(configuration.clock || null);
    setClockDraft(configuration.clock || null);
    setEntities(nextEntities);
    setProposedEntities(allEntities.filter(entity => entity.status === 'proposed'));
    setTemplates(templateResult?.templates || []);
    setDefinitions(configuration.definitions || []);
    setRecentTurns(groupRecentTurns(configuration));
    setPendingCount([
      ...(configuration.sceneChanges || []),
      ...(configuration.inventoryChanges || []),
      ...(configuration.changes || []),
      ...(configuration.progressChanges || []),
      ...(configuration.skillChanges || []),
      ...(configuration.conditionChanges || []),
      ...(configuration.entityChanges || []),
      ...(configuration.narrativeEvents || [])
    ].filter(change => change.status === 'pending' || change.status === 'proposed' || change.status === 'conflicting').length);
    setPendingTurn(configuration.pendingNarrativeTurn || null);
    setConditions(configuration.conditions || { enabled: false, catalog: [], active: [] });
    setInventory(inventoryResult?.success ? inventoryResult.inventory || [] : []);
    setVitals(vitalsResult || EMPTY_VITALS);
    const nextBackground = backgroundResult?.success ? backgroundResult.background : null;
    setBackground(nextBackground);
    onBackgroundChange(nextBackground);
  }, [api, onBackgroundChange, workspaceId]);

  useEffect(() => {
    load().catch(error => showToast(error.message, 'error'));
  }, [load, refreshKey, showToast]);

  // The panel stays mounted behind other workspace tabs, where edits do not all announce
  // themselves; coming back re-reads the scene instead of trusting what it last loaded.
  useEffect(() => {
    if (visible && !wasVisibleRef.current) setRefreshKey(value => value + 1);
    wasVisibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    const scheduleRefresh = () => {
      if (refreshFrameRef.current) return;
      refreshFrameRef.current = requestAnimationFrame(() => {
        refreshFrameRef.current = null;
        setRefreshKey(value => value + 1);
      });
    };
    const refresh = event => {
      if (!event.detail?.workspaceId || event.detail.workspaceId === workspaceId) {
        scheduleRefresh();
      }
    };
    window.addEventListener('roleplay-state-change', refresh);
    const unsubscribe = api.onRoleplayResourceChanges?.(payload => {
      if (payload?.workspaceId === workspaceId) scheduleRefresh();
    });
    return () => {
      window.removeEventListener('roleplay-state-change', refresh);
      unsubscribe?.();
      if (refreshFrameRef.current) cancelAnimationFrame(refreshFrameRef.current);
      refreshFrameRef.current = null;
    };
  }, [api, workspaceId]);

  const groups = useMemo(() => ({
    actors: entities.filter(entity => entity.type === 'Characters'
      || (entity.type === 'Creatures' && (entity.data?.scope || 'individual') !== 'group')),
    locations: entities.filter(entity => entity.type === 'Locations')
  }), [entities]);
  // The type rides along on the names map, so change rows can draw people and places as
  // dots in their type colour without another prop through every row.
  const names = useMemo(() => Object.assign(new Map(entities.map(entity => [entity.id, entity.canonicalName])), {
    types: new Map(entities.map(entity => [entity.id, entity.type]))
  }), [entities]);
  const typeLabels = useMemo(() => new Map(templates.map(template => [
    template.typeId,
    template.displayName || meta(template.typeId).label
  ])), [templates]);
  const actorOptions = groups.actors.map(entity => ({
    id: entity.id,
    label: entity.canonicalName,
    aliases: entity.aliases,
    group: entity.type.replace(/s$/, '')
  }));
  const locationOptions = useMemo(() => locationPresenceOptions(groups.locations), [groups.locations]);
  const player = groups.actors.find(entity => entity.id === settings.playerEntityId);
  // Each reload rebuilds the map; the chat only hears about it when a name really changed,
  // since every message row re-renders on a new one.
  const namesSignatureRef = useRef('');
  useEffect(() => {
    const signature = [...names].map(([id, name]) => id + '=' + name).join('|');
    if (signature === namesSignatureRef.current) return;
    namesSignatureRef.current = signature;
    onNamesChange?.(names);
  }, [names, onNamesChange]);
  useEffect(() => {
    onPlayerChange?.(player?.canonicalName || null);
  }, [onPlayerChange, player?.canonicalName]);
  const presentIds = new Set([
    ...(scene.participantIds || []),
    ...(scene.possibleObserverIds || []),
    ...(scene.nearbyIds || [])
  ]);
  const otherCharacters = groups.actors
    .filter(entity => entity.id !== settings.playerEntityId && presentIds.has(entity.id))
    .sort((left, right) => {
      const presenceOrder = Number(!scene.participantIds?.includes(left.id)) - Number(!scene.participantIds?.includes(right.id));
      return presenceOrder || left.canonicalName.localeCompare(right.canonicalName);
    });
  // A character the story brought in stays out of the cast until it is approved, but is named here.
  const awaitingReview = proposedEntities.filter(entity => presentIds.has(entity.id) && entity.id !== settings.playerEntityId);
  const processing = narrativeStateProcessing || readingTurn;
  const stale = Boolean(pendingTurn) && !processing;
  // Same action as Update now in Configuration: read the kept reply without waiting for the next turn.
  const updateNarrativeState = async () => {
    if (!pendingTurn || readingTurn) return;
    setReadingTurn(true);
    try {
      const result = await api.reprocessNarrativeStateTurn(workspaceId, pendingTurn.originId);
      if (!result?.success) return showToast(result?.error || 'Could not read the turn again.', 'error');
      window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
    } finally {
      setReadingTurn(false);
    }
  };
  const roleplayStatusLabel = processing
    ? 'Updating Narrative State'
    : stale
      ? "The reply you kept isn't read yet"
      : pendingCount > 0
      ? `${pendingCount} ${pendingCount === 1 ? 'change' : 'changes'} to review`
      : 'Active';
  const savePanelState = async nextCollapsed => {
    onCollapsedChange?.(nextCollapsed);
    setCollapsed(nextCollapsed);
    await api.setWorkspaceUiState?.(workspaceId, 'roleplay-quick-panel', { collapsed: nextCollapsed });
  };

  const resolveBackground = useCallback(async locationId => {
    if (!locationId) {
      setBackground(null);
      onBackgroundChange(null);
      return;
    }
    const result = await api.getRoleplayLocationBackground(workspaceId, locationId);
    const nextBackground = result?.success ? result.background : null;
    setBackground(nextBackground);
    onBackgroundChange(nextBackground);
  }, [api, onBackgroundChange, workspaceId]);

  const saveScene = async patch => {
    const result = await api.applyRoleplaySceneChange(workspaceId, patch);
    if (!result?.success) return showToast(result?.error || 'Could not update the scene.', 'error');
    const nextScene = { ...EMPTY_SCENE, ...result.scene };
    setScene(nextScene);
    if (Object.hasOwn(patch, 'locationId')) await resolveBackground(nextScene.locationId);
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
    return nextScene;
  };

  // A hand-picked place keeps the cast by default, so who stayed behind is unticked here instead.
  const changeLocation = locationId => {
    if (!locationId || locationId === scene.locationId || !otherCharacters.length) return saveScene({ locationId: locationId || null });
    setMoveDraft({ locationId, staying: new Set() });
  };

  const applyMove = async () => {
    const { locationId, staying } = moveDraft;
    const along = ids => (ids || []).filter(id => !staying.has(id));
    setMoveDraft(null);
    await saveScene({
      locationId,
      participantIds: along(scene.participantIds),
      possibleObserverIds: along(scene.possibleObserverIds),
      nearbyIds: along(scene.nearbyIds)
    });
  };

  const setPlayer = async entityId => {
    const result = await api.saveRoleplaySettings(workspaceId, { ...settings, playerEntityId: entityId });
    if (!result?.success) return showToast(result?.error || 'Could not change the controlled character.', 'error');
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  };

  const addCharacter = async entityId => {
    if (!entityId) return;
    await saveScene({ participantIds: [...new Set([...(scene.participantIds || []), entityId])] });
    setAddingCharacter(false);
  };

  const changePresence = async (entityId, presence) => {
    const patch = {
      participantIds: (scene.participantIds || []).filter(id => id !== entityId),
      possibleObserverIds: (scene.possibleObserverIds || []).filter(id => id !== entityId),
      nearbyIds: (scene.nearbyIds || []).filter(id => id !== entityId)
    };
    const key = presence === 'participating' ? 'participantIds' : 'nearbyIds';
    patch[key] = [...patch[key], entityId];
    await saveScene(patch);
  };

  const removeCharacter = async entityId => {
    await saveScene({
      participantIds: (scene.participantIds || []).filter(id => id !== entityId),
      possibleObserverIds: (scene.possibleObserverIds || []).filter(id => id !== entityId),
      nearbyIds: (scene.nearbyIds || []).filter(id => id !== entityId)
    });
  };

  const toggleEquipped = async item => {
    const result = await api.setRoleplayEquipped(workspaceId, settings.playerEntityId, item.itemId, !item.equipped);
    if (!result?.success) return showToast(result?.error || 'Could not update equipment.', 'error');
    setInventory(result.inventory || []);
  };

  const applyTransfer = async () => {
    const item = inventory.find(candidate => candidate.itemId === transfer.itemId);
    if (!item) return;
    const quantity = item.nature === 'unique' ? undefined : Math.min(item.quantity, Math.max(1, Number(transfer.quantity) || 1));
    const destinationId = transfer.targetId || (transfer.mode === 'location' ? scene.locationId : null);
    const patch = {
      itemId: item.itemId,
      fromHolderId: settings.playerEntityId,
      ...(transfer.mode === 'character' ? { toHolderId: destinationId } : { locationId: destinationId }),
      ...(item.equipped ? { equipped: false } : {}),
      ...(quantity ? { quantity } : {})
    };
    if ((transfer.mode === 'character' && !patch.toHolderId) || (transfer.mode === 'location' && !patch.locationId)) {
      return showToast('Choose a destination.', 'error');
    }
    const result = await api.applyRoleplayInventoryChange(workspaceId, patch);
    if (!result?.success) return showToast(result?.error || 'Could not move the item.', 'error');
    setTransfer(null);
    setRefreshKey(value => value + 1);
  };

  const uploadBackground = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !scene.locationId) return;
    const result = await api.uploadRoleplayLocationBackground(
      workspaceId,
      scene.locationId,
      file.path || '',
      file.name
    );
    if (!result?.success) return showToast(result?.error || 'Could not save the Location background.', 'error');
    setBackground(result.background);
    onBackgroundChange(result.background);
  };

  const removeBackground = async () => {
    const result = await api.setRoleplayLocationBackground(workspaceId, scene.locationId, null);
    if (!result?.success) return showToast(result?.error || 'Could not remove the Location background.', 'error');
    setBackground(result.background);
    onBackgroundChange(result.background);
  };

  const saveClock = async () => {
    const result = await api.saveRoleplayClock(workspaceId, clockDraft);
    if (!result?.success) return showToast(result?.error || 'Could not update RP time.', 'error');
    setClock(result.clock);
    setClockDraft(result.clock);
    setEditingClock(false);
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  };

  const resolveRecentChange = async (change, decision) => {
    const methods = {
      resource: api.resolveRoleplayResourceChange,
      progress: api.resolveRoleplayProgressChange,
      skill: api.resolveRoleplaySkillChange,
      condition: api.resolveRoleplayConditionChange,
      scene: api.resolveRoleplaySceneChange,
      inventory: api.resolveRoleplayInventoryChange,
      entity: api.resolveRoleplayEntityChange,
      narrative: api.resolveNarrativeStateEvent
    };
    const method = methods[change.kind];
    if (!method) return;
    setResolvingChangeId(change.id);
    const result = await method(workspaceId, change.id, decision);
    setResolvingChangeId(null);
    if (!result?.success) return showToast(result?.error || 'Could not resolve the Narrative State update.', 'error');
    setRefreshKey(value => value + 1);
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  };

  const setCondition = async (entityId, conditionId, active) => {
    const result = await api.setRoleplayEntityCondition(workspaceId, entityId, conditionId, active);
    if (!result?.success) return showToast(result?.error || 'Could not change the condition.', 'error');
    setRefreshKey(value => value + 1);
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  };

  // Ends the scene at the latest reply: its people's growth is weighed, as when the story moves on.
  const closeScene = async () => {
    setClosingScene(true);
    const result = await api.closeRoleplayScene(workspaceId);
    setClosingScene(false);
    setConfirmingEnd(false);
    if (!result?.success) return showToast(result?.error || 'Could not end the scene.', 'error');
    showToast(result.alreadyClosed
      ? 'This scene already ended.'
      : result.proposals
        ? `Scene ended. ${result.proposals} ${result.proposals === 1 ? 'growth change' : 'growth changes'} from ${result.turns} ${result.turns === 1 ? 'turn' : 'turns'}.`
        : `Scene ended. Nothing in its ${result.turns} ${result.turns === 1 ? 'turn' : 'turns'} earned growth.`, 'success');
    setRefreshKey(value => value + 1);
    window.dispatchEvent(new CustomEvent('roleplay-state-change', { detail: { workspaceId } }));
  };

  const conditionsOf = entityId => (conditions.active || []).filter(condition => condition.entityId === entityId);
  const conditionChips = entityId => conditions.enabled ? (
    <ConditionChips
      held={conditionsOf(entityId)}
      catalog={(conditions.catalog || []).filter(condition => condition.status === 'confirmed')}
      onAdd={conditionId => setCondition(entityId, conditionId, true)}
      onRemove={conditionId => setCondition(entityId, conditionId, false)}
    />
  ) : null;

  // Review opens the newest turn that waits, wherever Recent changes sits or however it was left.
  const reviewChanges = () => {
    const index = recentTurns.findIndex(turn => turn.changes.some(isPendingChange));
    setTab('scene');
    const saved = roleplayBlock(layout, 'recent-changes');
    if (saved.hidden || saved.collapsed) setBlock('recent-changes', { hidden: false, collapsed: false });
    if (index >= RECENT_TURN_LIMIT) setShowAllTurns(true);
    if (index >= 0) setExpandedTurnId(recentTurns[index].key);
    requestAnimationFrame(() => recentChangesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const openConfiguration = () => {
    onOpenConfiguration();
    openConfigurationSection('roleplay');
  };

  const openPanel = async target => {
    if (target === 'inventory') setTab('inventory');
    else if (target) setTab('scene');
    if (target === 'clock') setEditingClock(true);
    await savePanelState(false);
  };

  if (collapsed) {
    return (
      <RoleplayRail
        statusLabel={roleplayStatusLabel}
        processing={processing}
        pendingCount={pendingCount}
        stale={stale}
        onUpdate={updateNarrativeState}
        calendar={calendar}
        clock={clock}
        player={player}
        others={otherCharacters}
        locationName={names.get(scene.locationId)}
        locationType={locationOptions.find(option => option.id === scene.locationId)?.group}
        presenceOf={entityId => presenceOf(entityId, scene)}
        typeLabels={typeLabels}
        resourcesOf={entityId => vitals.resources.get(entityId) || []}
        conditionsOf={conditionsOf}
        backgroundUrl={appFileUrl(background?.imagePath)}
        progress={vitals.progress}
        inventoryCount={inventory.length}
        onOpen={openPanel}
        side={side}
      />
    );
  }

  const participants = otherCharacters.filter(entity => presenceOf(entity.id, scene) === 'participating');
  const nearby = otherCharacters.filter(entity => presenceOf(entity.id, scene) === 'nearby');
  const castRow = entity => (
    <div key={entity.id}>
      <CastRow
        entity={entity}
        typeLabel={typeLabels.get(entity.type)}
        presence={presenceOf(entity.id, scene)}
        resources={vitals.resources.get(entity.id) || []}
        conditions={conditions.enabled ? conditionsOf(entity.id) : []}
        onConditions={conditions.enabled ? () => setConditionEditorId(current => (current === entity.id ? null : entity.id)) : null}
        onPlay={() => setPlayer(entity.id)}
        onPresence={presence => changePresence(entity.id, presence)}
        onRemove={() => removeCharacter(entity.id)}
      />
      {conditionEditorId === entity.id && (
        <div className="animate-rise-in px-2 pb-1 pt-1.5">
          <div className="flex items-start gap-2 rounded-lg border border-border-subtle bg-surface-canvas/40 p-2">
            <div className="min-w-0 flex-1">{conditionChips(entity.id)}</div>
            <IconButton icon={X} label="Close conditions" size="sm" onClick={() => setConditionEditorId(null)} />
          </div>
        </div>
      )}
    </div>
  );
  const visibleTurns = showAllTurns ? recentTurns : recentTurns.slice(0, RECENT_TURN_LIMIT);
  const latestTurnNumber = recentTurns.find(turn => turn.frame && turn.turnNumber)?.turnNumber || null;
  const editPhase = DAYLIGHT[daylightPhase((clockDraft || clock)?.hour)];
  const EditPhaseIcon = editPhase.icon;

  // A drop lands where the line shows, wherever the pointer is released inside the panel: over
  // a gap or over the dragged block itself, the last line shown still counts.
  const acceptBlockDrop = event => {
    if (!blockDrag) return false;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    return true;
  };
  const dropBlock = event => {
    if (!blockDrag) return;
    event.preventDefault();
    event.stopPropagation();
    if (blockDrag.overId && blockDrag.overId !== blockDrag.id) moveBlock(blockDrag.id, blockDrag.overId, blockDrag.after);
    setBlockDrag(null);
  };
  const dragHandlers = id => ({
    onDragStart: event => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(BLOCK_DRAG_TYPE, id);
      setBlockDrag({ id, overId: null, after: false });
    },
    onDragOver: event => {
      if (!blockDrag || blockTab(blockDrag.id) !== blockTab(id) || !acceptBlockDrop(event)) return;
      if (id === blockDrag.id) return;
      const box = event.currentTarget.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      if (blockDrag.overId !== id || blockDrag.after !== after) setBlockDrag({ ...blockDrag, overId: id, after });
    },
    onDrop: dropBlock,
    onDragEnd: () => setBlockDrag(null),
  });
  // Places one block of a tab: its saved order, collapse and visibility, and the edit controls.
  const blockRenderer = tabId => {
    const visibleIds = blocksOfTab(layout, tabId).filter(block => !block.hidden).map(block => block.id);
    return (id, node, titled = false) => {
      if (!node && !editingLayout) return null;
      const saved = roleplayBlock(layout, id);
      const index = visibleIds.indexOf(id);
      const block = {
        ...saved,
        label: blockLabel(id),
        editing: editingLayout,
        canMoveUp: index > 0,
        canMoveDown: index >= 0 && index < visibleIds.length - 1,
        onToggle: () => setBlock(id, { collapsed: !saved.collapsed }),
        onStep: step => stepBlock(id, step),
        onHide: () => setBlock(id, { hidden: true }),
      };
      const dropEdge = blockDrag?.overId === id && blockDrag.id !== id ? (blockDrag.after ? 'after' : 'before') : null;
      return (
        <LayoutBlock key={id} block={block} titled={titled} dropEdge={dropEdge} dragging={blockDrag?.id === id} dragHandlers={dragHandlers(id)}>
          {node}
        </LayoutBlock>
      );
    };
  };
  const sceneBlock = blockRenderer('scene');
  const clockHidden = roleplayBlock(layout, 'clock').hidden;
  const hiddenBlocks = layout.roleplayBlocks.filter(block => block.hidden && [null, tab].includes(blockTab(block.id)));
  const CollapseIcon = side === 'left' ? PanelLeftClose : PanelRightClose;

  return (
    <aside aria-label="Roleplay" style={{ width: panelWidth }} className={`glass-rail glass-dense relative z-20 flex h-full shrink-0 flex-col border-border-subtle pt-10 shadow-2xl ${side === 'left' ? 'order-first border-r' : 'border-l'}`}>
      <PanelResizeHandle label="Resize Roleplay panel" {...resizeHandle} />
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle pl-4 pr-3">
        <div className="flex min-w-0 items-center gap-2.5 text-accent">
          <RoleplayStatus processing={processing} pendingCount={pendingCount} stale={stale} />
          <span className="block text-xs font-bold uppercase tracking-[0.16em]">Roleplay</span>
        </div>
        <div className="flex items-center gap-0.5">
          <IconButton icon={Settings2} label="Roleplay settings" size="sm" onClick={openConfiguration} />
          <IconButton
            ref={layoutMenuRef}
            icon={side === 'left' ? PanelsLeftBottom : PanelsRightBottom}
            label="Layout"
            size="sm"
            tone={editingLayout ? 'accent' : 'default'}
            aria-haspopup="menu"
            aria-expanded={layoutMenuOpen}
            onClick={() => setLayoutMenuOpen(open => !open)}
          />
          <Menu anchorRef={layoutMenuRef} open={layoutMenuOpen} onClose={() => setLayoutMenuOpen(false)} label="Layout" align={side === 'left' ? 'left' : 'right'}>
            <MenuItem
              icon={Move}
              label={editingLayout ? 'Stop editing' : 'Edit layout'}
              description={editingLayout ? undefined : 'Reorder, collapse or hide blocks.'}
              onSelect={() => { setLayoutMenuOpen(false); setEditingLayout(value => !value); }}
            />
            <MenuItem
              icon={ArrowLeftRight}
              label={side === 'left' ? 'Move to right' : 'Move to left'}
              onSelect={() => { setLayoutMenuOpen(false); setPanelSide('roleplay', side === 'left' ? 'right' : 'left'); }}
            />
            <MenuSeparator />
            <MenuItem
              icon={RotateCcw}
              label="Reset layout"
              description="Width, side and blocks go back to default."
              onSelect={() => { setLayoutMenuOpen(false); resetRoleplayLayout(); }}
            />
          </Menu>
          <IconButton icon={CollapseIcon} label="Collapse panel" size="sm" onClick={() => savePanelState(true)} />
        </div>
      </header>

      {/* The header has no room for it, so what needs the player shows here in full, with its action. */}
      {(processing || stale || pendingCount > 0) && (
        <div role="status" className={`flex shrink-0 items-center gap-2.5 border-b py-2 pl-4 pr-3 ${processing ? 'border-border-subtle bg-tint/[0.03]' : stale ? 'border-accent/20 bg-accent/[0.07]' : 'border-status-warning/20 bg-status-warning/[0.06]'}`}>
          {processing ? (
            <span className="min-w-0 flex-1 text-[0.8125rem] text-text-secondary">Updating Narrative State…</span>
          ) : stale ? (
            <>
              <RefreshCw aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
              <span className="min-w-0 flex-1 text-[0.8125rem] leading-snug text-text-primary">The reply you kept isn't read yet.</span>
              <Button variant="primary" size="sm" loading={readingTurn} onClick={updateNarrativeState}>Update</Button>
            </>
          ) : (
            <>
              <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-[0.6875rem] font-bold tabular-nums text-on-accent">{pendingCount > 99 ? '99+' : pendingCount}</span>
              <span className="min-w-0 flex-1 text-[0.8125rem] text-text-primary">{pendingCount === 1 ? 'change waits for your review' : 'changes wait for your review'}</span>
              <Button variant="ghost" size="sm" onClick={reviewChanges}>Review</Button>
            </>
          )}
        </div>
      )}

      {editingClock && calendar ? (
        <section aria-label="Date and time" className={`shrink-0 space-y-3 border-b border-border-subtle bg-gradient-to-br ${editPhase.band} to-transparent px-4 pb-4 pt-3`}>
          <div className="flex items-center gap-2.5">
            <span className={`flex h-[1.875rem] w-[1.875rem] shrink-0 items-center justify-center rounded-[0.5625rem] border ${editPhase.tile}`}><EditPhaseIcon aria-hidden="true" className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1 text-[0.8125rem] font-semibold text-text-primary">Date and time</span>
            <IconButton icon={X} label="Cancel" size="sm" onClick={() => { setClockDraft(clock); setEditingClock(false); }} />
          </div>
          <WorldDateInput calendar={calendar} value={clockDraft} includeTime allowClear={false} label="Roleplay date and time" emptyLabel="Set date and time" onChange={setClockDraft} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setClockDraft(clock); setEditingClock(false); }}>Cancel</Button>
            <Button variant="primary" size="sm" icon={Check} onClick={saveClock}>Save time</Button>
          </div>
        </section>
      ) : !clockHidden && (editingLayout ? (
        // While editing, the clock is a block like the others: its header and a hide button.
        <div className="shrink-0 px-3 pt-3">
          <div className="rounded-card border border-dashed border-tint/20 bg-tint/[0.02] px-2 py-1.5">
            <div className="flex min-h-7 items-center gap-2 px-1">
              <span className="eyebrow min-w-0 flex-1 truncate">Clock</span>
              <IconButton icon={EyeOff} label="Hide Clock" size="sm" onClick={() => setBlock('clock', { hidden: true })} />
            </div>
            <p className="px-1 pb-1 text-xs text-text-muted">Shown above the tabs.</p>
          </div>
        </div>
      ) : (
        <div className="relative shrink-0">
          <PanelClock calendar={calendar} clock={clock} onEdit={() => setEditingClock(true)} />
        </div>
      ))}

      <PanelTabs tab={tab} onChange={setTab} inventoryCount={inventory.length} />

      {/* Floats over the panel's foot, so entering edit mode moves nothing; the list gains room
          at its end instead, so its last block can scroll clear of the bar. */}
      {editingLayout && (
        <div className="absolute inset-x-0 bottom-0 z-30 border-t border-accent/25 bg-surface-raised shadow-overlay">
          <div className="flex items-center gap-2.5 bg-accent/[0.08] py-2.5 pl-4 pr-3">
            <Move aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-accent">Editing layout</span>
              <span className="block truncate text-[0.6875rem] text-text-muted">Drag a block, or use its arrows.</span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <Button variant="subtle" size="sm" onClick={resetRoleplayBlocks}>Reset</Button>
              <Button variant="primary" size="sm" onClick={() => setEditingLayout(false)}>Done</Button>
            </span>
          </div>
        </div>
      )}

      <div onDragOver={acceptBlockDrop} onDrop={dropBlock} className={`min-h-0 flex-1 overflow-y-auto px-3 pt-2 custom-scrollbar ${editingLayout ? 'pb-16' : 'pb-4'}`}>
        {tab === 'scene' ? (
          <div className={editingLayout ? 'space-y-3' : 'space-y-5'}>
            {blocksOfTab(layout, 'scene').map(({ id }) => sceneBlock(id, {
              location: (
                <section>
                  <LocationHero
                    locationId={scene.locationId}
                    locationName={names.get(scene.locationId)}
                    locationOptions={locationOptions}
                    onChangeLocation={changeLocation}
                    background={background}
                    inheritedFrom={background?.inherited ? (names.get(background.sourceLocationId) || 'a parent location') : null}
                    onChooseBackground={() => backgroundInputRef.current?.click()}
                    onRemoveBackground={removeBackground}
                  />
                  <input ref={backgroundInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={uploadBackground} />
                </section>
              ),
              'in-scene': (
                <section>
                  <SectionHead title="In scene" count={(player ? 1 : 0) + otherCharacters.length}>
                    <Button variant="subtle" size="sm" icon={Plus} aria-expanded={addingCharacter} onClick={() => setAddingCharacter(value => !value)}>Add</Button>
                  </SectionHead>
                  {addingCharacter && (
                    <div className="mb-2 animate-rise-in">
                      <SearchableSelect
                        value=""
                        onChange={addCharacter}
                        onClose={() => setAddingCharacter(false)}
                        options={actorOptions.map(option => presentIds.has(option.id) || option.id === settings.playerEntityId
                          ? { ...option, disabled: true, disabledLabel: 'In scene' }
                          : option)}
                        placeholder="Add a character"
                        searchPlaceholder="Search characters"
                        ariaLabel="Add a character to the scene"
                        searchInTrigger
                        autoOpen
                      />
                    </div>
                  )}
                  {player
                    ? (
                      <>
                        <PlayerCard entity={player} typeLabel={typeLabels.get(player.type)} resources={vitals.resources.get(player.id) || []} progress={vitals.progress?.entityId === player.id ? vitals.progress : null} conditions={conditionsOf(player.id).length || (conditions.catalog || []).some(condition => condition.status === 'confirmed') ? conditionChips(player.id) : null} />
                      </>
                    )
                    : <p className="rounded-card border border-dashed border-border-subtle px-3 py-5 text-center text-xs text-text-disabled">Choose who you play in Roleplay settings.</p>}
                  {participants.length > 0 && <CastGroup presence="participating" count={participants.length}>{participants.map(castRow)}</CastGroup>}
                  {nearby.length > 0 && <CastGroup presence="nearby" count={nearby.length}>{nearby.map(castRow)}</CastGroup>}
                  {awaitingReview.length > 0 && <p className="px-2 pt-2 text-xs text-text-subtle">Awaiting review in Recent changes: {awaitingReview.map(entity => entity.canonicalName).join(', ')}</p>}
                  {!otherCharacters.length && !awaitingReview.length && player && <p className="px-2 pt-3 text-center text-xs text-text-disabled">No one else is here.</p>}
                  {/* Ending weighs the scene's growth at once, so it sits apart from Add and asks first. */}
                  {confirmingEnd ? (
                    <div className="mt-3 animate-rise-in rounded-card border border-accent/30 bg-accent/[0.05] px-3 py-2.5">
                      <p className="text-[0.8125rem] leading-relaxed text-text-primary">{latestTurnNumber ? `End the scene at Turn ${latestTurnNumber}?` : 'End the scene here?'} Growth from its turns is weighed now.</p>
                      <div className="mt-2.5 flex justify-end gap-1.5">
                        <Button variant="ghost" size="sm" disabled={closingScene} onClick={() => setConfirmingEnd(false)}>Keep playing</Button>
                        <Button variant="primary" size="sm" icon={Flag} loading={closingScene} onClick={closeScene}>End scene</Button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingEnd(true)}
                      className="mt-3 flex h-[2.125rem] w-full items-center justify-center gap-2 rounded-control border border-border-subtle text-xs font-semibold text-text-muted transition-colors hover:border-border-default hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      <Flag aria-hidden="true" className="h-3.5 w-3.5" />End scene
                    </button>
                  )}
                </section>
              ),
              'recent-changes': (recentTurns.length > 0 || editingLayout) && (
                <section ref={recentChangesRef} className="scroll-mt-2">
                  <SectionHead title="Recent changes" />
                  <ol className="relative">
                    {visibleTurns.map((turn, index) => {
                      const day = turnDay(turn) || (index === 0 ? clockDay(clock) : null);
                      const previousDay = index ? visibleTurns.slice(0, index).reverse().map(turnDay).find(Boolean) || clockDay(clock) : null;
                      return (
                        <Fragment key={turn.key}>
                          {day && day !== previousDay && (
                            <li aria-hidden="true" className="flex items-center gap-2 px-1 pb-1 pt-1.5">
                              <span className="text-[0.6875rem] font-semibold text-text-secondary">{day}</span>
                              <span className="h-px flex-1 bg-border-subtle" />
                            </li>
                          )}
                          <RecentTurn
                            turn={turn}
                            last={index === visibleTurns.length - 1}
                            names={names}
                            definitions={definitions}
                            open={expandedTurnId === turn.key}
                            onToggle={() => setExpandedTurnId(current => current === turn.key ? null : turn.key)}
                            onResolve={resolveRecentChange}
                            resolvingChangeId={resolvingChangeId}
                          />
                        </Fragment>
                      );
                    })}
                  </ol>
                  {recentTurns.length > RECENT_TURN_LIMIT && (
                    <button
                      type="button"
                      onClick={() => setShowAllTurns(value => !value)}
                      className="ml-8 mt-1.5 rounded-md px-1 text-xs font-semibold text-text-muted transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      {showAllTurns ? 'Show fewer' : `Show ${recentTurns.length - RECENT_TURN_LIMIT} more`}
                    </button>
                  )}
                </section>
              ),
            }[id], id !== 'location'))}
          </div>
        ) : (
          <InventoryTab
            player={player}
            inventory={inventory}
            editing={editingLayout}
            onToggle={toggleEquipped}
            onTransfer={setTransfer}
            order={blocksOfTab(layout, 'inventory').map(block => block.id)}
            renderBlock={blockRenderer('inventory')}
          />
        )}
        {editingLayout && hiddenBlocks.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-3">
            <span className="mr-1 text-xs text-text-subtle">Hidden</span>
            {hiddenBlocks.map(block => (
              <Button key={block.id} variant="ghost" size="sm" icon={Eye} aria-label={`Show ${blockLabel(block.id)}`} onClick={() => setBlock(block.id, { hidden: false })}>
                {blockLabel(block.id)}
              </Button>
            ))}
          </div>
        )}
      </div>

      {moveDraft && (
        <Modal title="Who comes along?" icon={MapPin} onClose={() => setMoveDraft(null)} size="sm">
          <section className="space-y-3 p-5">
            <p className="text-sm text-text-muted">Moving to {names.get(moveDraft.locationId) || 'the new place'}. Untick anyone who stays where they are.</p>
            <div className="space-y-2">
              {otherCharacters.map(entity => (
                <Checkbox
                  key={entity.id}
                  label={entity.canonicalName}
                  checked={!moveDraft.staying.has(entity.id)}
                  onChange={checked => setMoveDraft(draft => {
                    const staying = new Set(draft.staying);
                    if (checked) staying.delete(entity.id);
                    else staying.add(entity.id);
                    return { ...draft, staying };
                  })}
                />
              ))}
            </div>
            <Button variant="primary" fullWidth onClick={applyMove}>Move</Button>
          </section>
        </Modal>
      )}
      {transfer && (
        <Modal
          title={`Move ${inventory.find(item => item.itemId === transfer.itemId)?.name || 'item'}`}
          icon={Backpack}
          onClose={() => setTransfer(null)}
          size="sm"
        >
          <TransferEditor
            transfer={transfer}
            setTransfer={setTransfer}
            item={inventory.find(item => item.itemId === transfer.itemId)}
            actors={actorOptions.filter(option => option.id !== settings.playerEntityId)}
            locations={locationOptions}
            currentLocationId={scene.locationId}
            onApply={applyTransfer}
          />
        </Modal>
      )}
    </aside>
  );
}

function TransferEditor({ transfer, setTransfer, item, actors, locations, currentLocationId, onApply }) {
  const options = transfer.mode === 'character' ? actors : locations;
  return (
    <section className="space-y-3 p-5">
      <p className="text-sm text-text-muted">{transfer.mode === 'character' ? 'Choose the character who will receive this item.' : 'Choose the world location where this item will be placed.'}</p>
      <SearchableSelect
        value={transfer.targetId || (transfer.mode === 'location' ? currentLocationId || '' : '')}
        onChange={targetId => setTransfer({ ...transfer, targetId })}
        options={options}
        placeholder={transfer.mode === 'character' ? 'Select character' : 'Select Location'}
      />
      {item?.nature === 'type' && (
        <label className="flex items-center justify-between text-xs font-medium text-text-muted">
          Quantity
          <input type="number" min="1" max={item.quantity} value={transfer.quantity} onChange={event => setTransfer({ ...transfer, quantity: event.target.value })} className="min-h-10 w-20 rounded-control border border-border-default bg-surface-input px-2 text-right text-sm text-text-primary outline-none focus:border-accent/50 focus:ring-2 focus:ring-accent/20" />
        </label>
      )}
      <Button variant="primary" fullWidth onClick={onApply}>Apply move</Button>
    </section>
  );
}


function turnTitle(turn) {
  if (turn.seeded) return SEEDED_BY.label;
  if (turn.manual) return 'Your edits';
  return turn.frame ? `Turn ${turn.turnNumber}` : 'Recent change';
}

// Story turns carry the in-game time; the day shows once above them. The player's own edits need neither.
function turnMoment(turn) {
  const point = turn.frame?.end;
  if (turn.manual || !point?.position) return '';
  return clockTime(point.position);
}

// The day a turn ended on, as its divider reads, without the era.
function turnDay(turn) {
  const point = turn.frame?.end;
  if (turn.manual || !point?.position) return null;
  return `${point.position.day} ${point.display?.monthName || `Month ${point.position.month}`} ${point.position.year}`;
}

const clockDay = clock => (clock ? `${clock.day} ${clock.monthName || `Month ${clock.month}`} ${clock.year}` : null);

function RecentTurn({ turn, last, names, definitions, open, onToggle, onResolve, resolvingChangeId }) {
  const pending = turn.changes.filter(isPendingChange).length;
  const kinds = [...new Set(turn.changes.map(change => change.kind))];
  const moment = turnMoment(turn);
  const weekday = turn.frame?.end?.display?.weekdayName;
  return (
    <li className="relative">
      {!last && <span aria-hidden="true" className="absolute bottom-[-0.5rem] left-[0.9375rem] top-5 w-px bg-border-subtle" />}
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        data-tooltip={moment ? [turn.frame?.end ? formatTurnDate(turn.frame.end) : '', moment, weekday].filter(Boolean).join(' · ') : undefined}
        className={`relative flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${open ? 'bg-tint/[0.05]' : 'hover:bg-tint/[0.03]'}`}
      >
        <span className="flex w-3.5 shrink-0 justify-center">
          <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full border ${turn.manual ? 'border-accent' : 'border-entity-event'} ${open ? (turn.manual ? 'bg-accent' : 'bg-entity-event') : 'bg-surface-panel'}`} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2 text-[0.8125rem]">
          <span className={`shrink-0 font-semibold ${turn.manual ? 'text-accent' : 'text-entity-event'}`}>{turnTitle(turn)}</span>
          {moment && <span className="truncate text-xs text-text-muted tabular-nums">{moment}</span>}
        </span>
        {pending > 0 && <span className="shrink-0 whitespace-nowrap rounded-full bg-status-warning/12 px-2 py-0.5 text-[0.6875rem] font-semibold text-status-warning">{pending} waiting</span>}
        <span className="flex shrink-0 items-center gap-1.5">
          {kinds.map(kind => <KindIcon key={kind} kind={kind} className="h-3 w-3" />)}
        </span>
        <ChevronRight aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-text-disabled transition-transform duration-200 ease-standard ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="mb-2 ml-8 mt-0.5 space-y-1.5 animate-rise-in">
          {turn.changes.map(change => (
            <RecentTurnChange
              key={`${change.kind}:${change.id}`}
              change={change}
              names={names}
              definitions={definitions}
              onResolve={onResolve}
              resolving={resolvingChangeId === change.id}
            />
          ))}
        </div>
      )}
    </li>
  );
}

function RecentTurnChange({ change, names, definitions, onResolve, resolving }) {
  const [lead, ...details] = describeRecentChange(change, names, definitions);
  const pending = isPendingChange(change);
  const kind = kindOf(change.kind);
  const rejected = change.status === 'rejected';
  return (
    <article className={`rounded-lg border border-border-subtle bg-surface-canvas/40 px-3 py-2.5 ${rejected ? 'opacity-55' : ''}`}>
      <div className="mb-1.5 flex min-w-0 items-center gap-2">
        <KindChip kind={change.kind} label={chipLabel(change, names, definitions)} className="min-w-0" />
        <span className="flex-1" />
        {change.status && (pending
          ? <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-status-warning/12 px-2 py-0.5 text-[0.6875rem] font-semibold text-status-warning"><Clock3 aria-hidden="true" className="h-3 w-3" />Waiting</span>
          : rejected
            ? <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[0.6875rem] text-text-muted"><X aria-hidden="true" className="h-3 w-3" />Rejected</span>
            : <Check aria-label={change.status.charAt(0).toUpperCase() + change.status.slice(1)} data-tooltip={change.status.charAt(0).toUpperCase() + change.status.slice(1)} className="h-3.5 w-3.5 shrink-0 text-status-success" />)}
      </div>
      {lead && <p className={`text-[0.8125rem] leading-relaxed text-text-secondary ${rejected ? 'line-through' : ''}`}>{lead}</p>}
      {details.map((detail, index) => (
        <p key={index} className="mt-1 flex gap-2 text-xs leading-relaxed text-text-muted">
          <span aria-hidden="true" className={kind.bullet}>•</span>
          <span className="min-w-0">{detail}</span>
        </p>
      ))}
      {pending && (
        <div className="mt-2 flex justify-end gap-1.5">
          <Button variant="ghost" size="sm" disabled={resolving} onClick={() => onResolve(change, 'rejected')}>Reject</Button>
          <Button variant="primary" size="sm" disabled={resolving} onClick={() => onResolve(change, 'approved')}>Approve</Button>
        </div>
      )}
    </article>
  );
}

// What a manual edit changes; a later edit to the same thing replaces the earlier one.
function manualTarget(change) {
  if (change.kind === 'scene') return 'scene';
  if (change.kind === 'inventory') return `inventory:${change.patch?.itemId}`;
  if (change.kind === 'resource') return `resource:${change.definitionId}:${change.entityId}`;
  if (change.kind === 'skill') return `skill:${change.skillId}:${change.entityId}`;
  if (change.kind === 'condition') return `condition:${change.conditionId}:${change.entityId}`;
  return `${change.kind}:${change.id}`;
}

// Turns come from message frames. Edits made in the panel have none, so every edit made
// since the last story turn gathers into one "You" entry, keeping only the latest edit of
// each thing; the next turn starts a new one. Without them the panel could not explain a
// change it shows.
function groupRecentTurns(configuration) {
  const frames = configuration.recentTurnFrames || [];
  const turns = new Map(frames.map(frame => [frame.originId, { ...frame, key: frame.originId, frame, changes: [] }]));
  const turnBefore = time => frames.reduce((latest, frame) => (frame.createdAt <= time ? frame.originId : latest), 'start');
  const add = (originId, change) => {
    if (!originId) return;
    // The bundled story's own setup gathers under Kallamo, apart from the player's edits.
    const seeded = originId === SEEDED_BY.provenanceId;
    const key = seeded ? originId : change.source === 'manual' ? `manual:after:${turnBefore(change.createdAt || 0)}` : originId;
    let turn = turns.get(key);
    if (!turn) {
      turn = { key, originId, frame: null, turnNumber: null, manual: change.source === 'manual', seeded, createdAt: change.createdAt || 0, changes: [] };
      turns.set(key, turn);
    }
    turn.createdAt = Math.max(turn.createdAt || 0, change.createdAt || 0);
    turn.changes.push(change);
  };
  (configuration.sceneChanges || []).forEach(change => add(change.provenanceId, { ...change, kind: 'scene' }));
  (configuration.inventoryChanges || []).forEach(change => add(change.provenanceId, { ...change, kind: 'inventory' }));
  // What story time moved joins the turn's Time entry as one line, not one entry per resource.
  const timeResourceChanges = new Map();
  (configuration.changes || []).forEach(change => {
    if (change.source !== 'time' || !change.provenanceId) return add(change.provenanceId, { ...change, kind: 'resource' });
    timeResourceChanges.set(change.provenanceId, [...(timeResourceChanges.get(change.provenanceId) || []), change]);
  });
  const traitNames = new Map((configuration.traits || []).map(trait => [trait.id, trait.name]));
  (configuration.progressChanges || []).forEach(change => add(change.provenanceId, { ...change, kind: 'progress', progressKind: change.kind, traitName: traitNames.get(change.traitId) }));
  skillChangeItems(configuration).forEach(change => add(change.provenanceId, change));
  conditionChangeItems(configuration).forEach(change => add(change.provenanceId, change));
  (configuration.entityChanges || []).forEach(change => add(change.provenanceId, { ...change, kind: 'entity' }));
  (configuration.narrativeEvents || []).forEach(record => {
    const originId = record.proposal?.evidence?.[0]?.originId;
    const event = record.proposal?.changeSet?.event;
    if (!originId || !event) return;
    add(originId, {
      id: event.id,
      kind: 'narrative',
      status: record.status,
      createdAt: Date.parse(record.proposal.provenance?.createdAt || '') || 0,
      record
    });
  });
  // A turn's end that the next turn, or the clock now, does not start from was set by hand.
  const ordered = [...frames].sort((left, right) => left.createdAt - right.createdAt);
  ordered.forEach((frame, index) => {
    const next = ordered[index + 1]?.start || clockPoint(configuration.clock);
    const adjustedTo = next?.position && frame.end?.position && !samePosition(next.position, frame.end.position) ? next : null;
    if (frame.advance || adjustedTo) add(frame.originId, { id: `${frame.originId}:time`, kind: 'time', status: 'applied', createdAt: frame.createdAt, frame, adjustedTo, resourceChanges: timeResourceChanges.get(frame.originId) || [] });
  });
  return [...turns.values()]
    .filter(turn => (turn.frame || turn.manual) && turn.changes.length)
    .map(turn => {
      const ordered = turn.changes.sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0));
      if (!turn.manual) return { ...turn, changes: ordered };
      const latest = new Map(ordered.map(change => [manualTarget(change), change]));
      return { ...turn, changes: [...latest.values()].sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0)) };
    })
    .sort((left, right) => (right.manual ? right.createdAt : right.frame?.createdAt || right.createdAt || 0) - (left.manual ? left.createdAt : left.frame?.createdAt || left.createdAt || 0))
    .slice(0, 12);
}

const POSITION_KEYS = ['eraId', 'year', 'month', 'day', 'hour', 'minute'];
const samePosition = (left, right) => POSITION_KEYS.every(key => (left[key] ?? null) === (right[key] ?? null));

function clockPoint(clock) {
  if (!clock) return null;
  return {
    position: Object.fromEntries(POSITION_KEYS.map(key => [key, clock[key]])),
    display: { monthName: clock.monthName, eraShortName: clock.eraShortName }
  };
}

const clockTime = position => `${String(position.hour ?? 0).padStart(2, '0')}:${String(position.minute ?? 0).padStart(2, '0')}`;

function isPendingChange(change) {
  return change.status === 'pending' || change.status === 'proposed' || change.status === 'conflicting';
}

function formatTurnDate(point) {
  const position = point.position;
  return `${position.day} ${point.display?.monthName || `Month ${position.month}`} ${position.year}${point.display?.eraShortName ? ` ${point.display.eraShortName}` : ''}`;
}

// The chip names the thing itself; the kind is already the icon.
function chipLabel(change, names, definitions) {
  if (change.kind === 'time') {
    const skipped = describeElapsed(change.frame?.advance?.duration);
    return skipped ? `${skipped} later` : 'Time';
  }
  const definitionName = change.definitionName || definitions.find(item => item.id === change.definitionId)?.name;
  return describeChange({ ...change, definitionName }, names).label || kindOf(change.kind).label;
}

function describeRecentChange(change, names, definitions) {
  if (change.kind === 'scene') return describeSceneChange(change.patch, names);
  if (change.kind === 'inventory') return describeInventoryChange(change.patch, names);
  if (change.kind === 'resource') {
    const definition = definitions.find(item => item.id === change.definitionId);
    const delta = change.delta ?? change.nextValue - change.previousValue;
    const amount = change.status === 'pending' ? `${delta > 0 ? '+' : '−'}${Math.abs(delta)}` : `${change.previousValue} → ${change.nextValue}`;
    return [`${definition?.name || 'Tracked state'} for ${names.get(change.entityId) || 'entity'}: ${amount}`, ...(change.reason ? [change.reason] : [])];
  }
  if (change.kind === 'progress') {
    const who = names.get(change.entityId) || 'Someone';
    const lead = change.progressKind === 'xp'
      ? `${who}: XP ${change.delta > 0 ? '+' : '−'}${Math.abs(change.delta)}`
      : change.progressKind === 'level'
        ? `${who} reached level ${change.nextValue}`
        : `${who}: ${change.traitName || 'Attribute'} ${change.previousValue} → ${change.nextValue}`;
    return [lead, ...(change.reason ? [change.reason] : [])];
  }
  if (change.kind === 'skill') return [describeSkillChange(change, names.get(change.entityId) || 'Someone'), ...(change.reason ? [change.reason] : [])];
  if (change.kind === 'condition') return [describeConditionChange(change, names.get(change.entityId) || 'Someone'), ...(change.reason ? [change.reason] : [])];
  if (change.kind === 'entity') {
    if (change.identityUpdate) {
      const identity = change.identityUpdate;
      const details = [];
      if (identity.canonicalName) details.push(`Name: ${identity.previousCanonicalName} → ${identity.canonicalName}.`);
      if (identity.aliases?.length) details.push(`Aliases added to ${identity.canonicalName || identity.previousCanonicalName}: ${identity.aliases.join(', ')}.`);
      if (identity.mergeIntoId && isPendingChange(change)) details.push('Approving merges the two sheets.');
      if (isPendingChange(change)) details.push('Awaiting identity review.');
      return details;
    }
    const label = change.proposal?.type?.replace(/s$/, '') || 'Entity';
    const action = change.createdEntity ? 'created' : isPendingChange(change) ? 'awaiting identity review' : 'matched';
    const lines = [`${label} ${action}: ${change.proposal?.name || 'Unnamed entity'}`];
    if (isPendingChange(change) && change.proposal?.decision === 'ambiguous' && change.proposal.reason) lines.push(change.proposal.reason);
    if (change.proposal?.type === 'Locations' && (change.proposal.size || change.proposal.insideId)) {
      const size = locationSizeLabel(change.proposal.size) || 'Location';
      const parent = change.proposal.insideId ? names.get(change.proposal.insideId) : null;
      lines.push(parent ? `${size} inside ${parent}.` : `${size}.`);
    }
    const profile = startingProfileText(change.proposal?.startingProfile);
    if (profile) lines.push(profile);
    return lines;
  }
  if (change.kind === 'narrative') {
    const proposal = change.record.proposal;
    const event = proposal.changeSet.event;
    const operations = proposal.changeSet.operations.map(operation => describeNarrativeOperation(operation, names)).filter(Boolean);
    return [event.description, ...operations];
  }
  if (change.kind === 'time') {
    const end = change.frame.end;
    const advance = change.frame.advance;
    const details = [advance ? `Time advanced to ${formatTurnDate(end)} at ${clockTime(end.position)}.` : `Time stayed at ${formatTurnDate(end)} at ${clockTime(end.position)}.`];
    if (change.adjustedTo) details.push(`Adjusted by you to ${formatTurnDate(change.adjustedTo)} at ${clockTime(change.adjustedTo.position)}.`);
    // A jump of days or more is the one time change worth reading twice, and a bound that
    // fired is the only sign the campaign clock did not do what the turn asked for.
    const skipped = describeElapsed(advance?.duration);
    if (skipped) details.push(`Elapsed: ${skipped}.`);
    if (advance?.clamped) details.push(`Limited from a requested ${describeElapsed(advance.requestedDuration) || 'longer span'}.`);
    if (advance?.raisedToMinimum) details.push('Raised to the minimum this move costs.');
    if (advance?.loweredToMove) details.push('Lowered to the most this move costs.');
    const resources = describeTimeResourceChanges(change.resourceChanges, names, definitions);
    if (resources) details.push(`Resources: ${resources}.`);
    const spanNote = describeSpanCheck(advance?.spanCheck);
    if (spanNote) details.push(spanNote.text.endsWith('.') ? spanNote.text : `${spanNote.text}.`);
    return details;
  }
  return ['Narrative State updated.'];
}

/** A duration in words, and nothing at all when it is under a day. */
function describeElapsed(duration) {
  if (!duration) return '';
  const parts = [
    [duration.years, 'year'],
    [duration.months, 'month'],
    [duration.days, 'day'],
    [duration.hours, 'hour']
  ].filter(([value]) => value > 0);
  if (!parts.length || (!duration.years && !duration.months && !duration.days)) return '';
  return parts.map(([value, unit]) => `${value} ${unit}${value === 1 ? '' : 's'}`).join(', ');
}

function describeSceneChange(patch, names) {
  const details = [];
  if (Object.hasOwn(patch || {}, 'locationId')) details.push(patch.locationId ? <EntityDots ids={[patch.locationId]} names={names} /> : 'No current location.');
  if (patch?.participantIds) details.push(<EntityDots label="Here" ids={patch.participantIds} names={names} />);
  if (patch?.possibleObserverIds?.length) details.push(<EntityDots label="Might notice" ids={patch.possibleObserverIds} names={names} />);
  if (patch?.nearbyIds) details.push(<EntityDots label="Nearby" ids={patch.nearbyIds} names={names} />);
  if (patch?.objectIds) details.push(<EntityDots label="Objects" ids={patch.objectIds} names={names} />);
  return details.length ? details : ['Scene state updated.'];
}

/** People, places and things as dots in their type colour, so the type reads without a word for it. */
function EntityDots({ label = '', ids, names }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
      {label && <span className="text-text-subtle">{label}:</span>}
      {!ids?.length && <span className="text-text-subtle">no one</span>}
      {(ids || []).map(id => (
        <span key={id} className="inline-flex max-w-[11rem] items-center gap-1.5 whitespace-nowrap">
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${meta(names.types?.get(id) || 'Characters').dot}`} />
          <span className="truncate text-text-secondary">{names.get(id) || 'Unknown'}</span>
        </span>
      ))}
    </span>
  );
}

function describeInventoryChange(patch, names) {
  const item = names.get(patch?.itemId) || 'Item';
  const quantity = patch?.quantity ? `${patch.quantity} × ` : '';
  const hasMove = Boolean(patch?.toHolderId || patch?.locationId || patch?.fromHolderId || patch?.fromLocationId);
  if (!hasMove && patch?.equipped !== undefined) {
    return [`${item} ${patch.equipped ? 'equipped' : 'unequipped'} by ${names.get(patch.holderId) || 'character'}.`];
  }
  const details = [];
  if (patch?.toHolderId) {
    const from = patch.fromHolderId || patch.fromLocationId;
    details.push(`${quantity}${item} moved${from ? ` from ${names.get(from) || 'its previous holder'}` : ''} to ${names.get(patch.toHolderId) || 'character'}.`);
  } else if (patch?.locationId) {
    const from = patch.fromHolderId || patch.fromLocationId;
    details.push(`${quantity}${item} moved${from ? ` from ${names.get(from) || 'its previous holder'}` : ''} to ${names.get(patch.locationId) || 'Location'}.`);
  } else if (patch?.fromHolderId || patch?.fromLocationId) {
    details.push(`${quantity}${item} removed from ${names.get(patch.fromHolderId || patch.fromLocationId) || 'its previous holder'}.`);
  }
  if (patch?.equipped !== undefined && patch?.fromHolderId) {
    details.push(`${item} was ${patch.equipped ? 'equipped for the recipient' : 'unequipped'} by ${names.get(patch.fromHolderId) || 'character'}.`);
  }
  return details.length ? details : [`${item} inventory state updated.`];
}

function describeNarrativeOperation(operation, names) {
  if (operation.type === 'assert-fact') return `Fact: ${describeProposition(operation.fact?.proposition, names)}`;
  if (operation.type === 'set-state') return `State: ${names.get(operation.state?.entityId) || 'Entity'} · ${operation.state?.property || 'property'} → ${displayValue(operation.state?.value, names)}`;
  if (operation.type === 'grant-awareness') return `${names.get(operation.awareness?.subjectId) || 'Entity'} became aware of ${names.get(operation.awareness?.targetId) || 'another entity'}.`;
  if (operation.type === 'grant-knowledge') {
    const knowledge = operation.knowledge;
    return `Knowledge: ${names.get(knowledge?.subjectId) || 'Entity'} learned ${describeProposition(knowledge?.proposition, names)} (${knowledge?.acquisition || 'acquired'}).`;
  }
  if (operation.type === 'set-belief') return `${names.get(operation.belief?.subjectId) || 'Entity'} now believes ${describeProposition(operation.belief?.proposition, names)}.`;
  if (operation.type === 'record-memory') return `Memory for ${names.get(operation.memory?.subjectId) || 'entity'}: ${operation.memory?.summary || 'Memory updated.'}`;
  if (operation.type === 'set-relationship') {
    const relationship = operation.relationship;
    const previous = Number.isFinite(relationship?.previousValue) ? relationship.previousValue : '?';
    return `Relationship bar: ${names.get(relationship?.sourceEntityId) || 'Entity'} → ${names.get(relationship?.targetEntityId) || 'Entity'} · ${previous} → ${relationship?.value}.`;
  }
  return null;
}

function describeProposition(proposition, names) {
  if (!proposition) return 'narrative fact updated';
  const subject = names.get(proposition.subjectId) || 'entity';
  return `${subject} · ${proposition.predicate || 'fact'}: ${displayValue(proposition.object, names)}`;
}

// Values may hold entity ids (a location, an owner); show the name the user knows.
function displayValue(value, names) {
  if (typeof value === 'string') return names.get(value) || value;
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.map(item => names.get(item) || item).join(', ');
  if (value === null || value === undefined) return 'empty';
  return JSON.stringify(value);
}

function nameList(ids, names) {
  return ids?.length ? ids.map(id => names.get(id) || 'Unknown entity').join(', ') : 'none';
}

function presenceOf(entityId, scene) {
  if (scene.participantIds?.includes(entityId)) return 'participating';
  return 'nearby';
}

// Portraits reach every avatar in the panel through context, loaded once per workspace.
function RoleplayQuickPanelWithPortraits(props) {
  const portraits = usePortraits(props.workspaceId, props.api);
  return <PortraitContext.Provider value={portraits}><RoleplayQuickPanel {...props} /></PortraitContext.Provider>;
}

export default memo(RoleplayQuickPanelWithPortraits);
