import React from 'react';
import { MdLock } from 'react-icons/md';

/**
 * Inline blurred placeholder — never puts real ingredient names or formulas into the DOM.
 */
export const MaskedInlineRecipe = ({ label = 'Masked', compact = false }) => (
    <span className="masked-recipe-inline" title="Recipes & ingredients are hidden for this user">
        <span className="masked-recipe-blur" aria-hidden="true">
            {compact ? '••••••' : '••••••••••••'}
        </span>
        <span className="masked-recipe-tag">
            <MdLock size={11} /> {label}
        </span>
    </span>
);

/**
 * Block-level blurred recipe / ingredients overlay (completely hides real ingredient names,
 * quantities, units, and batch breakdowns from DOM inspection and screen display).
 */
export const MaskedRecipePanel = ({
    title = 'Recipes & Ingredients Hidden',
    subtitle = 'Access to view recipe formulas and ingredient breakdowns is masked for your account.',
    rows = 3,
}) => (
    <div className="masked-recipe-block" role="status" aria-label={title}>
        <div className="masked-recipe-skeleton" aria-hidden="true">
            {Array.from({ length: rows }).map((_, idx) => (
                <div key={idx} className="masked-recipe-skeleton-row">
                    <span>••••••••••••••</span>
                    <span>••• kg</span>
                    <span>£••.••</span>
                </div>
            ))}
        </div>
        <div className="masked-recipe-overlay">
            <div className="masked-recipe-overlay-badge">
                <MdLock size={16} />
                <div>
                    <div className="masked-recipe-overlay-title">{title}</div>
                    {subtitle && <div className="masked-recipe-overlay-sub">{subtitle}</div>}
                </div>
            </div>
        </div>
    </div>
);
