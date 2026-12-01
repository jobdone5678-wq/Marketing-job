import { startErrorTelemetry } from '../../lib/telemetry';
import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { applyTheme, getTheme } from './theme';

startErrorTelemetry('panel');
applyTheme(getTheme());

const target = document.getElementById('app');
if (!target) throw new Error('sidepanel.html is missing its #app element');
mount(App, { target });
