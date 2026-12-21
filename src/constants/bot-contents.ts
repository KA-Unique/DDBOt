type TTabsTitle = {
    [key: string]: string | number;
};

type TDashboardTabIndex = {
    [key: string]: number;
};

export const tabs_title: TTabsTitle = Object.freeze({
    WORKSPACE: 'Workspace',
    CHART: 'Chart',
});

export const DBOT_TABS: TDashboardTabIndex = Object.freeze({
    DASHBOARD: 0,
    BOT_BUILDER: 1,
    AI_TRADING: 2,
    AI_SCANNER: 3,
    BOTS: 4,
    CHART: 5,
});

export const MAX_STRATEGIES = 10;

export const TAB_IDS = [
    'id-dbot-dashboard',
    'id-bot-builder',
    'id-ai-trading',
    'id-ai-scanner',
    'id-bots',
    'id-charts',
];

export const DEBOUNCE_INTERVAL_TIME = 500;
