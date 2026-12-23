import { translations } from './translations.js';

export class LanguageManager {
    constructor() {
        const savedLang = localStorage.getItem('rpp_language');
        /* A saved language that is no longer shipped falls back to English. */
        this.currentLang = savedLang && Object.hasOwn(translations, savedLang) ? savedLang : 'en';
        this.init();
    }

    init() {
        this.applyLanguage(this.currentLang);
        this.setupLanguageSelector();
    }

    setLanguage(lang) {
        if (translations[lang]) {
            this.currentLang = lang;
            localStorage.setItem('rpp_language', lang);
            this.applyLanguage(lang);
            // Update selector visualization if needed
            this.updateSelectorState();

            // Dispatch custom event to notify other components
            window.dispatchEvent(new CustomEvent('languageChanged', { detail: { language: lang } }));
        }
    }

    applyLanguage(lang) {
        const dict = translations[lang];
        if (!dict) return;

        document.querySelectorAll('[data-i18n]').forEach(element => {
            const key = element.getAttribute('data-i18n');
            if (dict[key]) {
                // If it's an input/button with value/title/placeholder, might need specific handling, 
                // but for mostly text content:
                if (element.tagName === 'INPUT' && element.getAttribute('placeholder')) {
                    element.placeholder = dict[key];
                } else {
                    // Preserve SVG elements before updating text
                    const svgElement = element.querySelector('svg');
                    const svgHTML = svgElement ? svgElement.outerHTML : '';

                    // Update text content
                    element.textContent = dict[key];

                    // Re-insert SVG if it existed
                    if (svgHTML) {
                        element.insertAdjacentHTML('afterbegin', svgHTML + ' ');
                    }
                }
            }
        });

        // Handle data-i18n-placeholder separately
        document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
            const key = element.getAttribute('data-i18n-placeholder');
            if (dict[key]) {
                element.placeholder = dict[key];
            }
        });

        document.querySelectorAll('[data-i18n-title]').forEach(element => {
            const text = dict[element.getAttribute('data-i18n-title')];
            if (!text) return;
            element.title = text;
            /* Icon-only buttons need the text as their name too */
            if (!/\p{L}/u.test(element.textContent)) element.setAttribute('aria-label', text);
        });

        document.querySelectorAll('[data-i18n-label]').forEach(element => {
            const text = dict[element.getAttribute('data-i18n-label')];
            if (text) element.setAttribute('aria-label', text);
        });

        document.documentElement.lang = lang;
    }

    setupLanguageSelector() {
        // Native select (hidden)
        const nativeSelect = document.getElementById('languageSelect');
        // Custom UI elements
        const customSelector = document.getElementById('customLangSelector');
        const langBtn = document.getElementById('langBtn');
        const dropdownMenu = document.getElementById('langDropdownMenu');
        const options = document.querySelectorAll('.lang-option');
        const currentFlag = document.getElementById('currentLangFlag');
        const currentCode = document.getElementById('currentLangCode');

        const updateUI = (lang) => {
            const selectedOption = document.querySelector(`.lang-option[data-value="${lang}"] img`);
            if (selectedOption) {
                currentFlag.style.backgroundImage = `url('${selectedOption.src}')`;
                currentCode.textContent = lang.toUpperCase();
            }
            if (nativeSelect) nativeSelect.value = lang;
        };

        // Initialize
        if (customSelector) {
            updateUI(this.currentLang);

            // Toggle Dropdown
            langBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropdownMenu.classList.toggle('open');
            });

            // Close on outside click
            document.addEventListener('click', (e) => {
                if (!customSelector.contains(e.target)) {
                    dropdownMenu.classList.remove('open');
                }
            });

            // Handle Selection
            options.forEach(opt => {
                opt.addEventListener('click', () => {
                    const lang = opt.getAttribute('data-value');
                    this.setLanguage(lang);
                    updateUI(lang);
                    dropdownMenu.classList.remove('open');
                });
            });
        }
    }

    updateSelectorState() {
        const selector = document.getElementById('languageSelect');
        if (selector) {
            selector.value = this.currentLang;
        }
    }

    /* The text for a key; {name} in it is replaced by values.name */
    get(key, values = {}) {
        const text = translations[this.currentLang]?.[key] || translations.en[key] || key;
        return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
    }
}
