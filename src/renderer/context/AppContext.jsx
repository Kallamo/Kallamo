import React, { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react';
import { useChatSession } from '../features/chat/useChatSession';
import { isGenerationEventForWorkspace, isRetryableGenerationError } from '../features/chat/generation-target';
import { createStore, useStore } from '../utils/store';

const AppContext = createContext();
const EMPTY_MESSAGE_PAGE = { messages: [], hasMore: false, oldestCursor: null };

export const useApp = () => useContext(AppContext);
export const useToast = () => useStore(useContext(AppContext).toastStore);
export const useReindexingProgress = () => useStore(useContext(AppContext).reindexStore);
export const useEngineDownloadProgress = () => useStore(useContext(AppContext).engineDownloadStore);
export const useStreamingText = () => useStore(useContext(AppContext).streamDisplayStore);

const api = window.electronAPI || {
  minimize: () => { }, maximize: () => { }, close: () => { },
  getApiProfiles: async () => [], saveApiProfile: async () => { }, deleteApiProfile: async () => { },
  getWritingProfiles: async () => [], saveWritingProfile: async () => { }, deleteWritingProfile: async () => { },
  getChats: async () => [], saveChat: async () => { }, deleteChat: async () => { }, getChatMessages: async () => [], getChatMessagePage: async () => EMPTY_MESSAGE_PAGE, saveMessage: async () => { }, deleteMessage: async () => { }, revertChatToMessage: async () => ({ success: true }),
  getWorkflows: async () => [], saveWorkflow: async () => { }, deleteWorkflow: async () => { },
  getVariables: async () => [], saveVariable: async () => { }, deleteVariable: async () => { },
  getSettings: async () => ({
    interface: { fontFamily: 'sans', fontSize: 'medium', layout: 'bubbles', blur: true, accentColor: '#FBCB2D', codeTheme: 'github-dark', lineNumbers: false },
    advanced: { chunkSize: 500, similarity: 0.3, retrievalStrictness: 0.3, profileKnowledgeTopK: 5, workspaceDocumentsTopK: 5, longTermMemoryTopK: 5, worldbuildEntityLimit: 15, worldbuildBreadth: 'balanced', executionDevice: 'cpu', ragDebug: false, agenticDebug: false, tokenDebug: false, narrativeStateDebug: false, archiveSummarization: true, embeddingEngine: 'local', embeddingApiProfileId: '', embeddingModelName: '', systemOutputLanguage: 'English', taggerMode: 'inherit-system', summarizerMode: 'inherit-system', retrievalPlannerMode: 'profile', agenticGate: 'auto', agenticToolProtocol: 'auto' }
  }),
  saveSettings: async () => { },
  getUiFlags: async () => ({}),
  setUiFlag: async () => { },
  getWhatsNewState: async () => ({ show: false }),
  markWhatsNewSeen: async () => { },
  getNewYearLetter: async () => ({ show: false }),
  markNewYearLetterSeen: async () => { },
  sendMessage: async () => { },
  cancelGeneration: () => { },
  onWorkflowProgress: () => () => { },
  onWorkflowError: () => () => { },
  onWorkflowContextOverflow: () => () => { },
  respondToError: () => { },
  respondToOverflow: () => { },
  installUpdate: () => { }, appReady: () => { },
  onUpdateAvailable: () => () => { },
  onUpdateDownloaded: () => () => { },
  onReindexProgress: () => () => { },
  onUpdateOutdated: () => () => { }
};

// Messages always carry dialogue spans; these root classes decide which markers get color.
const applyDialogueColor = (iface = {}) => {
  const root = document.documentElement;
  const markers = iface.coloredDialogue ? (iface.dialogueMarkers || ['quotes', 'dash']) : [];
  ['quotes', 'dash', 'guillemets'].forEach(mark => root.classList.toggle(`dialogue-${mark}`, markers.includes(mark)));
  root.style.setProperty('--dialogue-color', iface.dialogueColor || '#F9E29A');
};

export const AppProvider = ({ children }) => {
  const [currentView, setCurrentView] = useState('dashboard'); // 'dashboard', 'library', 'chat'
  const [activeWorkspaceView, setWorkspaceViewState] = useState('chat');
  const [chats, setChats] = useState([]);
  // False until the first chats and profiles arrive; the window is revealed only after that.
  const [dataReady, setDataReady] = useState(false);
  const [writingProfiles, setWritingProfiles] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [apiProfiles, setApiProfiles] = useState([]);
  const [variables, setVariables] = useState([]);
  const [settings, setSettings] = useState({
    interface: { fontFamily: 'sans', fontSize: 'medium', layout: 'bubbles', blur: true, accentColor: '#FBCB2D', codeTheme: 'github-dark', lineNumbers: false },
    advanced: { chunkSize: 500, similarity: 0.3, retrievalStrictness: 0.3, profileKnowledgeTopK: 5, workspaceDocumentsTopK: 5, longTermMemoryTopK: 5, worldbuildEntityLimit: 15, worldbuildBreadth: 'balanced', executionDevice: 'cpu', ragDebug: false, agenticDebug: false, tokenDebug: false, narrativeStateDebug: false, archiveSummarization: true, embeddingEngine: 'local', embeddingApiProfileId: '', embeddingModelName: '', systemOutputLanguage: 'English', taggerMode: 'inherit-system', summarizerMode: 'inherit-system', retrievalPlannerMode: 'profile', agenticGate: 'auto', agenticToolProtocol: 'auto' }
  });

  // One-time UI hints (coach-marks). Keyed booleans persisted in the settings
  // table; once true, the matching hint never shows again.
  const [uiFlags, setUiFlags] = useState({});
  // First-visit guides wait for this, so an empty set before the read never counts as "not seen".
  const [uiFlagsLoaded, setUiFlagsLoaded] = useState(false);

  // What's New modal: opens once per version bump (driven by the main process),
  // and can be reopened any time from Settings → About.
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [whatsNewState, setWhatsNewState] = useState({ version: null, latest: false, pill: false, focusLatest: false });
  const [newYearLetterOpen, setNewYearLetterOpen] = useState(false);

  const [showOverflowModal, setShowOverflowModal] = useState(false);
  const [overflowData, setOverflowData] = useState(null);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [errorData, setErrorData] = useState(null);
  const chatSession = useChatSession({ api, setChats, setCurrentView });
  // The Chat and Roleplay tabs show the same session; switching between them switches its conversation.
  const selectThreadRef = useRef(chatSession.selectThread);
  selectThreadRef.current = chatSession.selectThread;
  const setActiveWorkspaceView = useCallback(view => {
    if (view === 'chat' || view === 'roleplay') selectThreadRef.current(view);
    setWorkspaceViewState(view);
  }, []);
  const {
    activeChatId,
    setIsGenerating,
    setGenerationProgress,
    enqueueStreamDisplay,
    clearStreamDisplay
  } = chatSession;
  const activeChatIdRef = useRef(activeChatId);

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    setGenerationProgress(null);
    clearStreamDisplay();
  }, [activeChatId]);

  const [updateStatus, setUpdateStatus] = useState('idle'); // 'idle' | 'available' | 'downloaded' | 'outdated'
  const [updateVersion, setUpdateVersion] = useState('');

  // Progress and toasts update often and are read only by their overlays, so they live
  // in stores; an update re-renders the overlay, not every consumer of this context.
  const [reindexStore] = useState(() => createStore(null)); // { status, message, ... }
  const setReindexingProgress = reindexStore.set;

  const [updateOutdatedUrl, setUpdateOutdatedUrl] = useState('');
  const [updatePlatform, setUpdatePlatform] = useState('');

  const [engineStatus, setEngineStatus] = useState({ installed: false, platform: '', arch: '' });
  const [engineDownloadStore] = useState(() => createStore(null)); // { status: 'idle'|'downloading'|'verifying'|'extracting'|'completed'|'error', loaded, total, percent, error }
  const setEngineDownloadProgress = engineDownloadStore.set;

  const [toastStore] = useState(() => createStore(null)); // { message, type: 'success' | 'error' | 'info', show: boolean, action?: { label, onClick } }
  const setToast = toastStore.set;
  const toastTimeoutRef = useRef(null);

  const showToast = useCallback((message, type = 'info', duration = null, action = null) => {
    // Errors linger much longer by default so they can actually be read.
    const ms = duration != null ? duration : (type === 'error' ? 14000 : 4000);
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    setToast({ message, type, show: true, action });
    toastTimeoutRef.current = setTimeout(() => {
      setToast(prev => prev ? { ...prev, show: false } : null);
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!api.onRoleplayResourceChanges) return undefined;
    return api.onRoleplayResourceChanges(({ changes = [] }) => {
      const pending = changes.filter(change => change.status === 'pending' || change.status === 'proposed' || change.status === 'conflicting').length;
      const applied = changes.filter(change => change.status === 'applied' || change.status === 'approved').length;
      if (pending) showToast(`${pending} roleplay state ${pending === 1 ? 'change needs' : 'changes need'} review.`, 'info', 8000);
      if (applied) showToast(`${applied} roleplay state ${applied === 1 ? 'change was' : 'changes were'} applied.`, 'success', 6000);
    });
  }, []);

  const loadInitialData = async () => {
    try {
      const fetchedSettings = await api.getSettings();
      if (fetchedSettings) {
        setSettings(fetchedSettings);
        if (fetchedSettings.interface && fetchedSettings.interface.accentColor) {
          document.documentElement.style.setProperty('--app-accent', fetchedSettings.interface.accentColor);
        }
        applyDialogueColor(fetchedSettings.interface);
      }

      const fetchedChats = await api.getChats();
      setChats(fetchedChats);

      const fetchedProfiles = await api.getWritingProfiles();
      setWritingProfiles(fetchedProfiles);

      const fetchedWorkflows = await api.getWorkflows();
      setWorkflows(fetchedWorkflows);

      const fetchedApis = await api.getApiProfiles();
      setApiProfiles(fetchedApis);
      setDataReady(true);

      const fetchedVariables = await api.getVariables();
      setVariables(fetchedVariables || []);

      const fetchedFlags = await api.getUiFlags();
      setUiFlags(fetchedFlags || {});
      setUiFlagsLoaded(true);

      const whatsNew = await api.getWhatsNewState();
      if (whatsNew) setWhatsNewState({ version: whatsNew.version || null, latest: Boolean(whatsNew.latest), pill: Boolean(whatsNew.pill) });
      if (whatsNew?.show) setWhatsNewOpen(true);

      const letter = await api.getNewYearLetter();
      if (letter?.show) setNewYearLetterOpen(true);

      await refreshEngineStatus();
    } catch (error) {
      console.error("Error loading initial data:", error);
      setDataReady(true);
    }
  };

  useEffect(() => {
    loadInitialData();
  }, []);

  useEffect(() => {
    if (dataReady) api.appReady?.();
  }, [dataReady]);

  useEffect(() => {
    const unsubProgress = api.onWorkflowProgress((progress) => {
      if (!isGenerationEventForWorkspace(progress, activeChatIdRef.current)) return;
      setGenerationProgress(progress);
    });

    const unsubStreamToken = api.onStreamToken ? api.onStreamToken((payload) => {
      if (!isGenerationEventForWorkspace(payload, activeChatIdRef.current)) return;
      enqueueStreamDisplay(payload);
    }) : () => { };

    const unsubError = api.onWorkflowError((err) => {
      if (!isGenerationEventForWorkspace(err, activeChatIdRef.current)) return;
      setErrorData(err);
      setShowErrorModal(true);
      setIsGenerating(false);
    });

    const unsubOverflow = (data) => {
      if (!isGenerationEventForWorkspace(data, activeChatIdRef.current)) return;
      setOverflowData(data);
      setShowOverflowModal(true);
    };
    const unsubOverflowEvent = api.onWorkflowContextOverflow(unsubOverflow);

    const unsubUpdateAvailable = api.onUpdateAvailable ? api.onUpdateAvailable((version) => {
      setUpdateStatus('available');
      setUpdateVersion(version);
      showToast(`Downloading update v${version}...`, 'info');
    }) : () => { };

    const unsubUpdateDownloaded = api.onUpdateDownloaded ? api.onUpdateDownloaded((version) => {
      setUpdateStatus('downloaded');
      setUpdateVersion(version);
      showToast(`Update v${version} has been downloaded and is ready to install!`, 'success', 8000);
    }) : () => { };

    const unsubReindexProgress = api.onReindexProgress ? api.onReindexProgress((data) => {
      if (data.status === 'idle') {
        // Engine not installed, inform without blocking the UI
        showToast(data.message || 'Download the Local AI Engine to enable local indexing.', 'info', 8000);
        setReindexingProgress(null);
        return;
      }
      setReindexingProgress(data);
      if (data.status === 'completed') {
        showToast(data.message || 'Knowledge Base upgrade complete!', 'success', 6000);
        setTimeout(() => setReindexingProgress(null), 3000);
      } else if (data.status === 'error') {
        showToast(data.message || 'Re-indexing failed.', 'error', 8000);
        setTimeout(() => setReindexingProgress(null), 5000);
      }
    }) : () => { };

    const unsubUpdateOutdated = api.onUpdateOutdated ? api.onUpdateOutdated((data) => {
      setUpdateStatus('outdated');
      setUpdateVersion(data.version);
      setUpdateOutdatedUrl(data.url);
      setUpdatePlatform(data.platform || '');
    }) : () => { };

    const unsubDownloadEngineProgress = api.onDownloadEngineProgress ? api.onDownloadEngineProgress((data) => {
      setEngineDownloadProgress(data);
      if (data.status === 'completed') {
        showToast("Local AI Engine installed successfully!", "success");
        setTimeout(() => setEngineDownloadProgress(null), 3000);
      } else if (data.status === 'error') {
        if (data.isBackground) {
          showToast(
            "Local AI Engine couldn't be downloaded automatically. Open Settings to check and install it manually.",
            "error",
            12000,
            { label: "Open Settings", onClick: () => openSettings('engine', 'embedding') }
          );
        } else {
          showToast(`Engine installation failed: ${data.error}`, "error");
        }
        setTimeout(() => setEngineDownloadProgress(null), 5000);
      }
    }) : () => { };

    const unsubSettingsChanged = api.onSettingsChanged ? api.onSettingsChanged(() => {
      console.log('Settings changed in database, reloading...');
      loadInitialData();
    }) : () => { };

    const unsubTaggingFailed = api.onWorldIndexTaggingFailed ? api.onWorldIndexTaggingFailed((data) => {
      const reason = (data?.error || 'the System AI did not respond').replace(/\.+$/, '');
      showToast(
        `Entity tagging failed: ${reason}. Your text and vector retrieval were preserved, but World Index tags were skipped.`,
        'error',
        10000,
        { label: "Open Settings", onClick: () => openSettings('engine', 'tagger') }
      );
    }) : () => { };

    return () => {
      unsubProgress();
      unsubStreamToken();
      unsubError();
      unsubOverflowEvent();
      unsubUpdateAvailable();
      unsubUpdateDownloaded();
      unsubReindexProgress();
      unsubUpdateOutdated();
      unsubDownloadEngineProgress();
      unsubSettingsChanged();
      unsubTaggingFailed();
      clearStreamDisplay();
    };
  }, []);

  const refreshEngineStatus = async () => {
    if (api.getEngineStatus) {
      try {
        const status = await api.getEngineStatus();
        setEngineStatus(status);
      } catch (err) {
        console.error("Failed to get engine status:", err);
      }
    }
  };

  const downloadEngine = async () => {
    if (!api.downloadEngine) return;
    setEngineDownloadProgress({ status: 'downloading', loaded: 0, total: 100, percent: 0 });
    try {
      await api.downloadEngine();
      await refreshEngineStatus();
    } catch (err) {
      console.error("Failed to download engine:", err);
      // Don't show error state for user-initiated cancellation (handled by cancel handler's progress event)
      if (err.message && !err.message.includes('cancelled')) {
        setEngineDownloadProgress({ status: 'error', error: err.message || 'Download failed' });
      }
    }
  };

  const cancelEngineDownload = async () => {
    if (api.cancelEngineDownload) {
      try {
        await api.cancelEngineDownload();
      } catch (err) {
        console.error("Failed to cancel engine download:", err);
      }
    }
    setEngineDownloadProgress(null);
  };

  const deleteEngine = async () => {
    if (!api.deleteEngine) return;
    try {
      await api.deleteEngine();
      await refreshEngineStatus();
      showToast("Local AI Engine uninstalled successfully.", "success");
    } catch (err) {
      console.error("Failed to delete engine:", err);
      showToast("Failed to delete Local AI Engine.", "error");
    }
  };

  const updateAccentColor = (color) => {
    document.documentElement.style.setProperty('--app-accent', color);
  };

  const handleSaveSettings = async (newSettings) => {
    await api.saveSettings(newSettings);
    setSettings(newSettings);
    if (newSettings.interface && newSettings.interface.accentColor) {
      updateAccentColor(newSettings.interface.accentColor);
    }
    applyDialogueColor(newSettings.interface);
  };

  const handleSaveProfile = async (profile) => {
    await api.saveWritingProfile(profile);
    const updated = await api.getWritingProfiles();
    setWritingProfiles(updated);
  };

  const handleDeleteProfile = async (id) => {
    await api.deleteWritingProfile(id);
    const updated = await api.getWritingProfiles();
    setWritingProfiles(updated);
  };

  const handleSaveWorkflow = async (workflow) => {
    await api.saveWorkflow(workflow);
    const updated = await api.getWorkflows();
    setWorkflows(updated);
  };

  const handleDeleteWorkflow = async (id) => {
    await api.deleteWorkflow(id);
    const updated = await api.getWorkflows();
    setWorkflows(updated);
  };

  const handleSaveVariable = async (variable) => {
    await api.saveVariable(variable);
    const updated = await api.getVariables();
    setVariables(updated || []);
  };

  const handleDeleteVariable = async (id) => {
    await api.deleteVariable(id);
    const updated = await api.getVariables();
    setVariables(updated || []);
  };

  const handleSaveApiProfile = async (profile) => {
    await api.saveApiProfile(profile);
    const updated = await api.getApiProfiles();
    setApiProfiles(updated);
  };

  const handleDeleteApiProfile = async (id) => {
    await api.deleteApiProfile(id);
    const [updated, profiles, fresh] = await Promise.all([api.getApiProfiles(), api.getWritingProfiles(), api.getSettings()]);
    setApiProfiles(updated);
    setWritingProfiles(profiles);
    if (fresh) setSettings(fresh);
  };

  const handleRespondToError = (decision) => {
    if (decision !== 'interrupt' && !isRetryableGenerationError(errorData)) return;
    api.respondToError(decision, errorData?.runId);
    setShowErrorModal(false);
    setErrorData(null);
    if (decision === 'interrupt') {
      setIsGenerating(false);
      setGenerationProgress(null);
    } else if (isRetryableGenerationError(errorData)) {
      setIsGenerating(true);
    }
  };

  const handleRespondToOverflow = (decision, editedText) => {
    api.respondToOverflow(decision, editedText, overflowData?.runId);
    setShowOverflowModal(false);
    setOverflowData(null);
  };

  const [settingsRequest, setSettingsRequest] = useState(null);
  const openSettings = (tab = 'api', section = null) => setSettingsRequest({ tab, section });
  const clearSettingsRequest = () => setSettingsRequest(null);

  // Record a one-time hint as seen: flip it locally (so it disappears at once)
  // and persist so it never returns. Fire-and-forget on the write.
  const dismissHint = (key) => {
    setUiFlags(prev => (prev[key] ? prev : { ...prev, [key]: true }));
    api.setUiFlag(key);
  };

  // Opening it, from the pill or from Settings, is what retires the pill; the pill also lands on the patch's notes.
  const openWhatsNew = (focusLatest = false) => {
    setWhatsNewOpen(true);
    setWhatsNewState(prev => ({ ...prev, pill: false, focusLatest: focusLatest === true }));
  };

  const closeWhatsNew = () => {
    setWhatsNewOpen(false);
    api.markWhatsNewSeen('global');
  };

  const closeNewYearLetter = () => {
    setNewYearLetterOpen(false);
    api.markNewYearLetterSeen();
  };

  const activeChat = chats.find(c => c.id === activeChatId);

  // Opened from a workspace, the Library returns to it; the workspace stays mounted underneath.
  const [libraryOrigin, setLibraryOrigin] = useState(null); // null | { chatId }
  // { profileId, focus: 'connection' } for the Library to open on arrival.
  const [libraryRequest, setLibraryRequest] = useState(null);
  useEffect(() => {
    if (currentView !== 'library') setLibraryOrigin(null);
  }, [currentView]);
  const openLibrary = (request = null) => {
    if (currentView === 'chat' && activeChatId) setLibraryOrigin({ chatId: activeChatId });
    setLibraryRequest(request);
    setCurrentView('library');
  };
  const closeLibrary = () => {
    const back = libraryOrigin && libraryOrigin.chatId === activeChatId && chats.some(c => c.id === activeChatId);
    setCurrentView(back ? 'chat' : 'dashboard');
  };
  const clearLibraryRequest = () => setLibraryRequest(null);

  return (
    <AppContext.Provider value={{
      currentView, setCurrentView,
      libraryOrigin, libraryRequest, openLibrary, closeLibrary, clearLibraryRequest,
      activeWorkspaceView, setActiveWorkspaceView,
      settingsRequest, openSettings, clearSettingsRequest,
      chats, setChats, dataReady,
      writingProfiles, setWritingProfiles,
      workflows, setWorkflows,
      apiProfiles, setApiProfiles,
      settings, setSettings, handleSaveSettings,
      uiFlags, uiFlagsLoaded, dismissHint,
      whatsNewOpen, whatsNewState, openWhatsNew, closeWhatsNew,
      newYearLetterOpen, closeNewYearLetter,
      activeChatId, activeChat,
      ...chatSession,
      handleSaveProfile, handleDeleteProfile,
      handleSaveWorkflow, handleDeleteWorkflow,
      handleSaveApiProfile, handleDeleteApiProfile,
      variables, setVariables,
      handleSaveVariable, handleDeleteVariable,
      showOverflowModal, setShowOverflowModal, overflowData, handleRespondToOverflow,
      showErrorModal, setShowErrorModal, errorData, handleRespondToError,
      toastStore, showToast,
      updateStatus, updateVersion, updateOutdatedUrl, updatePlatform,
      reindexStore,
      engineStatus, setEngineStatus, engineDownloadStore, setEngineDownloadProgress, refreshEngineStatus, downloadEngine, cancelEngineDownload, deleteEngine,
      electronAPI: api
    }}>
      {children}
    </AppContext.Provider>
  );
};
