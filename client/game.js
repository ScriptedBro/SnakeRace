/**
 * Game logic.
 *
 * Updates the UI by parsing Torii responses.
 * Sends transactions to the chain using controller account.
 */

const NAMESPACE = 'di';
const POSITION_MODEL = 'Position';
const STATE_MODEL = 'PlayerState';
const APPLE_MODEL = 'Apple';
const POWER_MODEL = 'PowerUp';
const HIGHSCORE_MODEL = 'Highscore';

const ACTIONS_CONTRACT = 'di-actions';
const GRID_SIZE = 20;

function updateFromEntitiesData(entities) {
  entities.forEach((entity) => {
    updateFromEntityData(entity);
  });
}

function updateFromEntityData(entity) {
  if (entity.models) {
    if (entity.models[NAMESPACE][POSITION_MODEL]) {
      const p = entity.models[NAMESPACE][POSITION_MODEL];
      setPlayerPosition(p.x, p.y, p.length);
    }
    if (entity.models[NAMESPACE][STATE_MODEL]) {
      const s = entity.models[NAMESPACE][STATE_MODEL];
      updateHud(s.score, s.alive, s.powerup_kind, s.powerup_moves_left);
      
      // Fetch highscore for current mode (Highscore has composite key: player, mode)
      // We need to query it separately since subscription uses single key
      if (s.mode !== undefined && currentAccount && currentManifest) {
        fetchHighscoreForMode(s.mode);
      }
      
      // Check if player just died (alive changed from true to false)
      if (lastPlayerAlive && !s.alive && gameActive) {
        // Player hit wall - score already reset to 0 on-chain
        gameEndReason = 'wall';
        currentPlayerScore = 0; // Score is already 0 from on-chain
        // No need to update highscore - score is 0
        endGame('AI', 'wall');
        lastPlayerAlive = false; // Update state
        return;
      }
      lastPlayerAlive = s.alive;
      
      // Freeze AI when FREEZE powerup is activated
      // Detect when freeze is activated: powerup_kind changes TO 2 (from any other value)
      // This works even if player eats another freeze powerup while already frozen
      if (s.powerup_kind === 2 && lastPlayerPowerKind !== 2) {
        // Freeze just activated - reset freeze timer (this works for second activation too)
        aiFrozenUntil = Date.now() + 10000; // 10 second freeze
        console.log('Freeze powerup activated, AI frozen for 10 seconds');
      } else if (s.powerup_kind === 2 && aiFrozenUntil > 0 && Date.now() >= aiFrozenUntil) {
        // Freeze expired - reset on-chain powerup_kind
        aiFrozenUntil = 0;
        if (currentAccount && currentManifest) {
          clearPowerupTx(currentAccount, currentManifest).catch(() => {});
        }
      } else if (s.powerup_kind !== 2 && lastPlayerPowerKind === 2) {
        // Clear freeze when powerup ends or changes
        aiFrozenUntil = 0;
      }
      lastPlayerPowerKind = s.powerup_kind;
      
      // Track DOUBLE_POINTS duration (powerup_moves_left now represents seconds 0-10)
      if (s.powerup_kind === 1 && lastPlayerPowerKind !== 1) {
        // DoublePoints just activated - start 10 second timer
        doublePointsStartTime = Date.now();
        if (doublePointsTimer) clearInterval(doublePointsTimer);
        doublePointsTimer = setInterval(() => {
          if (!gameActive || gamePaused) return;
          const elapsed = Math.floor((Date.now() - doublePointsStartTime) / 1000);
          if (elapsed >= 10) {
            // DoublePoints expired - reset on-chain powerup_kind
            doublePointsStartTime = 0;
            clearInterval(doublePointsTimer);
            doublePointsTimer = null;
            if (currentAccount && currentManifest) {
              clearPowerupTx(currentAccount, currentManifest).catch(() => {});
            }
          }
          // Update HUD to show remaining time
          updateHud(currentPlayerScore, true, 1, Math.max(0, 10 - elapsed));
        }, 1000);
        console.log('DoublePoints activated, duration: 10 seconds');
      } else if (s.powerup_kind === 1 && doublePointsStartTime > 0) {
        // Check if DoublePoints expired (while still showing as active on-chain)
        const elapsed = Math.floor((Date.now() - doublePointsStartTime) / 1000);
        if (elapsed >= 10) {
          // DoublePoints expired - reset on-chain powerup_kind
          doublePointsStartTime = 0;
          if (doublePointsTimer) {
            clearInterval(doublePointsTimer);
            doublePointsTimer = null;
          }
          if (currentAccount && currentManifest) {
            clearPowerupTx(currentAccount, currentManifest).catch(() => {});
          }
        }
      } else if (lastPlayerPowerKind === 1 && s.powerup_kind !== 1) {
        // DoublePoints expired or changed - clear timer
        doublePointsStartTime = 0;
        if (doublePointsTimer) {
          clearInterval(doublePointsTimer);
          doublePointsTimer = null;
        }
      }
    }
    if (entity.models[NAMESPACE][APPLE_MODEL]) {
      const a = entity.models[NAMESPACE][APPLE_MODEL];
      setApple(a.x, a.y, a.active);
    }
    if (entity.models[NAMESPACE][POWER_MODEL]) {
      const pu = entity.models[NAMESPACE][POWER_MODEL];
      setPowerUp(pu.x, pu.y, pu.active, pu.kind);
    }
    // Highscore model has composite keys (player, mode), so it's fetched separately
    // via fetchHighscoreForMode() when we know the current mode from PlayerState
  }
}

function updateHud(score, alive, powerKind, powerMoves) {
  // Always update currentPlayerScore from on-chain state
  const newScore = score || 0;
  currentPlayerScore = newScore;
  
  const scoreEl = document.getElementById('score-display');
  const statusEl = document.getElementById('status-display');
  const powerEl = document.getElementById('power-display');
  if (scoreEl) scoreEl.innerHTML = `💰 Score: <span class="text-pink-400">${newScore}</span>`;
  
  // Update status display - check for player freeze first
  if (statusEl) {
    if (playerFrozenUntil > 0 && Date.now() < playerFrozenUntil && gameActive) {
      const remaining = Math.ceil((playerFrozenUntil - Date.now()) / 1000);
      statusEl.innerHTML = `🎮 Status: <span class="text-red-400">🧊 Frozen by AI! (${remaining}s)</span>`;
    } else {
      const statusText = alive ? 'Playing' : 'Game Over';
      const statusColor = alive ? 'text-green-400' : 'text-red-400';
      statusEl.innerHTML = `🎮 Status: <span class="${statusColor}">${statusText}</span>`;
    }
  }
  let p, emoji, powerColor;
  let displayText = '';
  if (powerKind === 1) {
    p = 'DoublePoints';
    emoji = '💎';
    powerColor = 'text-purple-400';
    // Calculate remaining seconds for DoublePoints
    if (doublePointsStartTime > 0) {
      const elapsed = Math.floor((Date.now() - doublePointsStartTime) / 1000);
      const remaining = Math.max(0, 10 - elapsed);
      displayText = ` (${remaining}s)`;
      if (remaining === 0 && gameActive) {
        // DoublePoints expired - clear it (already handled in updateFromEntityData)
        doublePointsStartTime = 0;
        if (doublePointsTimer) {
          clearInterval(doublePointsTimer);
          doublePointsTimer = null;
        }
      }
    } else if (powerMoves > 0) {
      displayText = ` (${powerMoves}s)`;
    }
  } else if (powerKind === 2) {
    p = 'Freeze';
    emoji = '🧊';
    powerColor = 'text-pink-400';
    displayText = '';
    // Check if freeze expired but on-chain state hasn't updated yet
    if (aiFrozenUntil > 0 && Date.now() >= aiFrozenUntil && gameActive) {
      // Freeze expired - clear on-chain powerup_kind
      aiFrozenUntil = 0;
      if (currentAccount && currentManifest) {
        clearPowerupTx(currentAccount, currentManifest).catch(() => {});
      }
      // Update display to show None
      p = 'None';
      emoji = '';
      powerColor = 'text-purple-400';
      displayText = '';
    }
  } else {
    p = 'None';
    emoji = '';
    powerColor = 'text-purple-400';
    displayText = '';
  }
  if (powerEl) powerEl.innerHTML = `⚡ Power: <span class="${powerColor}">${emoji} ${p}${displayText}</span>`;
  
  // Check and update highscore during gameplay if score >= highscore
  // Only during active gameplay, not when game has ended
  if (gameActive && alive) {
    checkAndUpdateHighscoreDuringGameplay();
  }
}

// Simple canvas-less grid rendering in DOM
let gridCells = [];
let appleCanvas = null;
let appleCtx = null;
let playerState = { x: 0, y: 0, length: 1 };
let bodyPositions = [];
let prevHead = null;
let appleState = { active: false, x: 0, y: 0 };
let powerState = { active: false, x: 0, y: 0 };

// Off-chain AI state
let aiState = { x: 0, y: 0 };
let aiScore = 0;
let aiInterval = null;
let aiLastAppleKey = '';
let aiLastPowerupKey = ''; // Track last powerup AI activated to prevent duplicate activation
let currentAccount = null;
let currentManifest = null;
let aiLength = 1;
let aiBodyPositions = [];
let aiPrevHead = null;
let aiFrozenUntil = 0;
let lastPlayerPowerKind = 0;
let powerupSpawnTime = 0;
let powerupDespawnTimer = null;
let doublePointsTimer = null; // Timer for DoublePoints duration
let doublePointsStartTime = 0; // When DoublePoints was activated
// AI powerup state
let aiPowerupKind = 0; // 0=None, 1=DoublePoints, 2=Freeze
let aiDoublePointsUntil = 0; // Timestamp when AI DoublePoints expires
let playerFrozenUntil = 0; // Timestamp when player is frozen (by AI freeze powerup)
let gameActive = false;
let gamePaused = false;
let lastPlayerAlive = true; // Track previous alive state to detect changes
let gameEndReason = ''; // Track why game ended (wall, self-collision, timeout, AI-win)

// Timer
let gameTimer = 120; // 2 minutes
let timerInterval = null;

// Player score tracking
let currentPlayerScore = 0;

// Highscore
let highscore = 0;
const HIGHSCORE_KEY = 'snake-race-highscore';
let lastHighscoreUpdateScore = -1; // Track last score we tried to update highscore for

function loadHighscore() {
  // Don't load from localStorage on init - only use on-chain highscore
  // localStorage is only used as backup when on-chain update fails
  highscore = 0;
  updateHighscoreDisplay();
}

function saveHighscoreLocal(score) {
  // Save to localStorage as backup (on-chain is primary)
  try {
    localStorage.setItem(HIGHSCORE_KEY, score.toString());
  } catch (e) {
    console.error('Failed to save highscore to localStorage:', e);
  }
}

function updateHighscoreDisplay() {
  const highscoreEl = document.getElementById('highscore-display');
  if (highscoreEl) {
    highscoreEl.innerHTML = `🏆 Highscore: <span class="text-yellow-400">${highscore}</span>`;
  }
}

// Fetch highscore for a specific mode (Highscore has composite keys: player, mode)
async function fetchHighscoreForMode(mode) {
  if (!currentAccount || typeof window === 'undefined') return;
  
  try {
    // Query Torii GraphQL API for Highscore model with composite keys
    const query = `
      query {
        models(where: { 
          model: "di-Highscore", 
          keys: ["${currentAccount.address}", "${mode.toString()}"] 
        }, limit: 1) {
          edges {
            node {
              keys
              models {
                ... on di_Highscore {
                  score
                }
              }
            }
          }
        }
      }
    `;

    const response = await fetch('http://localhost:8080/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
    });

    if (response.ok) {
      const result = await response.json();
      if (result.data?.models?.edges && result.data.models.edges.length > 0) {
        const entry = result.data.models.edges[0].node.models.find(m => m.__typename === 'di_Highscore') || result.data.models.edges[0].node.models[0];
        if (entry && entry.score !== undefined) {
          const newHighscore = parseInt(entry.score) || 0;
          if (newHighscore !== highscore) {
            highscore = newHighscore;
            updateHighscoreDisplay();
            console.log('Highscore updated from Torii:', highscore, 'for mode', mode);
          }
          return;
        }
      }
    }
    
    // Fallback: Try REST API (format: /entities?model=di-Highscore&keys=address,mode)
    const restResponse = await fetch(`http://localhost:8080/entities?model=di-Highscore&keys=${currentAccount.address},${mode}`);
    if (restResponse.ok) {
      const restData = await restResponse.json();
      if (restData && Array.isArray(restData) && restData.length > 0) {
        const item = restData[0];
        if (item.models && item.models.length > 0) {
          const entry = item.models.find(m => m.__typename === 'di_Highscore') || item.models[0];
          if (entry && entry.score !== undefined) {
            const newHighscore = parseInt(entry.score) || 0;
            if (newHighscore !== highscore) {
              highscore = newHighscore;
              updateHighscoreDisplay();
              console.log('Highscore updated from REST API:', highscore, 'for mode', mode);
            }
          }
        }
      }
    }
  } catch (error) {
    console.warn('Failed to fetch highscore for mode:', mode, error);
  }
}

async function updateHighscoreTx(account, manifest) {
  // Call on-chain update_highscore system
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  const scoreToUpdate = currentPlayerScore; // Capture score at call time
  console.log('updateHighscoreTx called with score:', scoreToUpdate, 'current highscore:', highscore);
  
  try {
    // Use single-call form to match other single-entry execute calls (some connectors
    // expect an object rather than an array for a single transaction).
    const tx = await account.execute({
      contractAddress: action_addr,
      entrypoint: 'update_highscore',
      calldata: [],
    });
    console.log('Update highscore transaction sent:', tx);
    // Also save locally as backup
    saveHighscoreLocal(scoreToUpdate);
    // Mark that we've updated for this score
    lastHighscoreUpdateScore = scoreToUpdate;
    // The highscore will be updated from Torii subscription when the on-chain state changes
  } catch (e) {
    console.error('update_highscore failed:', e);
    // Fallback: save locally
    if (scoreToUpdate >= highscore) {
      saveHighscoreLocal(scoreToUpdate);
      highscore = scoreToUpdate;
      updateHighscoreDisplay();
      lastHighscoreUpdateScore = scoreToUpdate;
    }
    throw e; // Re-throw so caller knows it failed
  }
}

function checkAndUpdateHighscoreDuringGameplay() {
  // Only update if:
  // 1. Game is active and not paused
  // 2. Score is >= current highscore
  // 3. We haven't already sent a transaction for this exact score (to avoid spam)
  // 4. Not already updating
  if (!gameActive || gamePaused || !currentAccount || !currentManifest || highscoreUpdateInProgress) {
    return;
  }
  
  if (currentPlayerScore >= highscore && currentPlayerScore !== lastHighscoreUpdateScore && currentPlayerScore > 0) {
    // Update highscore on-chain during gameplay
    console.log('Updating highscore during gameplay:', currentPlayerScore);
    highscoreUpdateInProgress = true;
    updateHighscoreTx(currentAccount, currentManifest).then(() => {
      highscoreUpdateInProgress = false;
      // Fetch updated highscore for current mode
      const modeSelect = document.getElementById('ai-mode-select');
      const currentMode = modeSelect ? parseInt(modeSelect.value) : 0;
      setTimeout(() => {
        if (typeof fetchHighscoreForMode === 'function') {
          fetchHighscoreForMode(currentMode);
        }
      }, 1500);
      
      // Refresh leaderboard after highscore update
      if (typeof window !== 'undefined' && typeof window.fetchLeaderboard === 'function') {
        setTimeout(() => {
          try {
            window.fetchLeaderboard();
          } catch (e) {
            console.warn('Failed to refresh leaderboard after highscore update:', e);
          }
        }, 1500);
      }
    }).catch(err => {
      console.warn('Failed to update highscore during gameplay:', err);
      highscoreUpdateInProgress = false;
    });
  }
}

function checkAndUpdateHighscore(finalScore) {
  // Check if new highscore (will be updated on-chain)
  return finalScore >= highscore;
}

function resizeCanvas() {
  if (!appleCanvas) return;
  const container = appleCanvas.parentElement;
  if (!container) return;
  const rect = container.getBoundingClientRect();
  // Set canvas size to match container
  appleCanvas.width = rect.width;
  appleCanvas.height = rect.height;
}

function buildGrid() {
  const grid = document.getElementById('grid');
  if (!grid) return;
  grid.innerHTML = '';
  gridCells = [];
  for (let y = 0; y < GRID_SIZE; y++) {
    const row = [];
    for (let x = 0; x < GRID_SIZE; x++) {
      const cell = document.createElement('div');
      cell.className = 'aspect-square rounded-sm bg-cell outline outline-1 outline-slate-800';
      row.push(cell);
      grid.appendChild(cell);
    }
    gridCells.push(row);
  }
  
  // Initialize canvas for apple rendering
  appleCanvas = document.getElementById('apple-canvas');
  if (appleCanvas) {
    appleCtx = appleCanvas.getContext('2d');
    // Resize canvas to match container
    resizeCanvas();
    // Handle window resize
    window.addEventListener('resize', () => {
      resizeCanvas();
      renderScene();
    });
  }
  
  renderScene();
}

function setPlayerPosition(x, y, length) {
  // Check for wall collision immediately (client-side detection)
  if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) {
    // Player hit wall - score already reset to 0 on-chain
    gameEndReason = 'wall';
    currentPlayerScore = 0;
    // No need to update highscore - score is 0
    endGame('AI', 'wall');
    return;
  }
  
  // Fill in any skipped squares between last head and new head to avoid gaps
  const pushSeg = (sx, sy) => {
    bodyPositions.unshift({ x: sx, y: sy });
    if (bodyPositions.length > Math.max(1, length)) {
      bodyPositions = bodyPositions.slice(0, length);
    }
  };

  if (prevHead) {
    let cx = prevHead.x;
    let cy = prevHead.y;
    // step along axis until we reach new head
    while (cx !== x || cy !== y) {
      if (x > cx) cx += 1; else if (x < cx) cx -= 1; else if (y > cy) cy += 1; else if (y < cy) cy -= 1;
      pushSeg(cx, cy);
    }
  } else {
    pushSeg(x, y);
  }

  playerState = { x, y, length };
  prevHead = { x, y };
  // Player self-collision detection (client-side)
  if (bodyPositions.slice(1).some(seg => seg.x === x && seg.y === y)) {
    // Reset on-chain score to zero then end game
    // But first save the current score for highscore update
    const finalScore = currentPlayerScore;
    gameEndReason = 'self-collision';
    if (currentAccount && currentManifest && !highscoreUpdateInProgress) {
      // Update highscore BEFORE resetting - use multicall to ensure atomic execution
      // This ensures update_highscore reads the score BEFORE reset sets it to 0
      highscoreUpdateInProgress = true;
      const action_addr = currentManifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
      
      // Multicall: update_highscore first, then reset_my_score
      // This ensures the score is still valid when update_highscore reads it
      currentAccount.execute([
        { contractAddress: action_addr, entrypoint: 'update_highscore', calldata: [] },
        { contractAddress: action_addr, entrypoint: 'reset_my_score', calldata: [] },
      ]).then(() => {
        console.log('Self-collision: Updated highscore and reset score');
        highscoreUpdateInProgress = false;
        lastHighscoreUpdateScore = finalScore;
        // Refresh leaderboard after highscore update
        if (typeof window !== 'undefined' && typeof window.fetchLeaderboard === 'function') {
          setTimeout(() => {
            try {
              window.fetchLeaderboard();
            } catch (e) {
              console.warn('Failed to refresh leaderboard after self-collision:', e);
            }
          }, 1500);
        }
        endGame('AI', 'self-collision');
      }).catch((err) => {
        console.error('Failed to update highscore/reset score on self-collision:', err);
        highscoreUpdateInProgress = false;
        // Still end the game even if transaction fails
        endGame('AI', 'self-collision');
      });
    } else {
      endGame('AI', 'self-collision');
    }
    return;
  }
  renderScene();
}

function setApple(x, y, active) {
  appleState = { x, y, active };
  renderScene();
}

function setPowerUp(x, y, active, kind) {
  // If powerup becomes inactive, reset AI powerup tracking
  if (!active && powerState.active) {
    aiLastPowerupKey = '';
  }
  
  powerState = { x, y, active, kind };
  
  // Track spawn time and set despawn timer
  if (active) {
    powerupSpawnTime = Date.now();
    // Reset AI powerup tracking when new powerup spawns
    aiLastPowerupKey = '';
    if (powerupDespawnTimer) clearTimeout(powerupDespawnTimer);
    powerupDespawnTimer = setTimeout(() => {
      if (powerState.active && !(playerState.x === powerState.x && playerState.y === powerState.y)) {
        // Despawn powerup on-chain if not eaten by player or AI
        if (currentAccount && currentManifest) {
          despawnPowerupTx(currentAccount, currentManifest).catch(() => {});
        }
      }
    }, 5000);
  } else {
    if (powerupDespawnTimer) {
      clearTimeout(powerupDespawnTimer);
      powerupDespawnTimer = null;
    }
  }
  
  renderScene();
}

function drawAppleOnCanvas() {
  if (!appleCtx || !appleState.active || !inBounds(appleState.x, appleState.y)) {
    if (appleCtx) appleCtx.clearRect(0, 0, appleCanvas.width, appleCanvas.height);
    return;
  }

  // Clear canvas
  appleCtx.clearRect(0, 0, appleCanvas.width, appleCanvas.height);

  // Get the actual cell element at apple position for accurate positioning
  const targetCell = gridCells[appleState.y]?.[appleState.x];
  if (!targetCell) return;

  const cellRect = targetCell.getBoundingClientRect();
  const canvasRect = appleCanvas.getBoundingClientRect();

  // Calculate center of the cell relative to canvas
  const cellCenterX = cellRect.left + cellRect.width / 2 - canvasRect.left;
  const cellCenterY = cellRect.top + cellRect.height / 2 - canvasRect.top;
  const radius = Math.min(cellRect.width, cellRect.height) * 0.38;
  
  // Draw realistic apple
  appleCtx.save();
  
  // Main apple body (red with slight oval shape)
  const gradient = appleCtx.createRadialGradient(
    cellCenterX - radius * 0.3, 
    cellCenterY - radius * 0.3, 
    0,
    cellCenterX, 
    cellCenterY, 
    radius * 1.2
  );
  gradient.addColorStop(0, '#ff6b6b'); // Lighter red highlight
  gradient.addColorStop(0.6, '#ef4444'); // Main red
  gradient.addColorStop(1, '#dc2626'); // Darker red shadow
  
  appleCtx.fillStyle = gradient;
  appleCtx.beginPath();
  // Slightly oval shape for more realistic apple
  appleCtx.ellipse(cellCenterX, cellCenterY, radius, radius * 1.1, 0, 0, Math.PI * 2);
  appleCtx.fill();
  
  // Add darker shadow on bottom right
  appleCtx.fillStyle = '#b91c1c';
  appleCtx.beginPath();
  appleCtx.ellipse(
    cellCenterX + radius * 0.2, 
    cellCenterY + radius * 0.3, 
    radius * 0.6, 
    radius * 0.7, 
    0, 
    0, 
    Math.PI * 2
  );
  appleCtx.globalCompositeOperation = 'multiply';
  appleCtx.fill();
  appleCtx.globalCompositeOperation = 'source-over';
  
  // Draw stem (brown)
  appleCtx.strokeStyle = '#92400e';
  appleCtx.lineWidth = Math.max(2, radius * 0.15);
  appleCtx.lineCap = 'round';
  appleCtx.beginPath();
  appleCtx.moveTo(cellCenterX, cellCenterY - radius * 0.9);
  appleCtx.lineTo(cellCenterX, cellCenterY - radius * 1.15);
  appleCtx.stroke();
  
  // Draw leaf (green)
  const leafX = cellCenterX + radius * 0.3;
  const leafY = cellCenterY - radius * 1.05;
  appleCtx.fillStyle = '#22c55e';
  appleCtx.beginPath();
  // Leaf shape (simple oval rotated)
  appleCtx.ellipse(leafX, leafY, radius * 0.25, radius * 0.15, -0.5, 0, Math.PI * 2);
  appleCtx.fill();
  
  // Add leaf vein
  appleCtx.strokeStyle = '#16a34a';
  appleCtx.lineWidth = 1;
  appleCtx.beginPath();
  appleCtx.moveTo(leafX, leafY);
  appleCtx.lineTo(leafX + radius * 0.2, leafY - radius * 0.05);
  appleCtx.stroke();
  
  // Final highlight shine
  appleCtx.fillStyle = 'rgba(255, 255, 255, 0.3)';
  appleCtx.beginPath();
  appleCtx.arc(cellCenterX - radius * 0.4, cellCenterY - radius * 0.5, radius * 0.3, 0, Math.PI * 2);
  appleCtx.fill();
  
  appleCtx.restore();
}

function drawPowerupOnCanvas() {
  if (!appleCtx || !powerState.active || !inBounds(powerState.x, powerState.y)) {
    // Powerup clearing is handled in renderScene which calls this
    return;
  }

  // Get the actual cell element at powerup position for accurate positioning
  const targetCell = gridCells[powerState.y]?.[powerState.x];
  if (!targetCell) return;

  const cellRect = targetCell.getBoundingClientRect();
  const canvasRect = appleCanvas.getBoundingClientRect();

  // Calculate center of the cell relative to canvas
  const cellCenterX = cellRect.left + cellRect.width / 2 - canvasRect.left;
  const cellCenterY = cellRect.top + cellRect.height / 2 - canvasRect.top;
  const size = Math.min(cellRect.width, cellRect.height) * 0.8; // Large enough for clear emoji visibility
  
  appleCtx.save();
  
  // Set font for emoji rendering - use larger size for better visibility
  const fontSize = size;
  // Use a font that supports emojis well
  appleCtx.font = `${fontSize}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Android Emoji", "EmojiSymbols", "EmojiOne Mozilla", "Twemoji Mozilla", Arial, sans-serif`;
  appleCtx.textAlign = 'center';
  appleCtx.textBaseline = 'middle';
  
  if (powerState.kind === 1) {
    // DoublePoints - Gem emoji (💎) - matches sidebar and help modal
    appleCtx.fillText('💎', cellCenterX, cellCenterY);
  } else if (powerState.kind === 2) {
    // Freeze - Ice cube emoji (🧊) - matches sidebar and help modal
    appleCtx.fillText('🧊', cellCenterX, cellCenterY);
  }
  
  appleCtx.restore();
}

function renderScene() {
  if (gridCells.length === 0) return;
  // reset
  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      gridCells[y][x].className = 'aspect-square rounded-sm bg-cell outline outline-1 outline-slate-800';
    }
  }
  // Clear canvas first
  if (appleCtx) {
    appleCtx.clearRect(0, 0, appleCanvas.width, appleCanvas.height);
  }
  // Draw apple and powerups on canvas
  drawAppleOnCanvas();
  drawPowerupOnCanvas();
  if (inBounds(aiState.x, aiState.y)) {
    gridCells[aiState.y][aiState.x].className = 'aspect-square rounded-sm bg-yellow-400';
  }
  // AI body
  for (let i = aiBodyPositions.length - 1; i >= 1; i--) {
    const seg = aiBodyPositions[i];
    if (inBounds(seg.x, seg.y)) {
      gridCells[seg.y][seg.x].className = 'aspect-square rounded-sm bg-yellow-300';
    }
  }
  // player body
  for (let i = bodyPositions.length - 1; i >= 1; i--) {
    const seg = bodyPositions[i];
    if (inBounds(seg.x, seg.y)) {
      gridCells[seg.y][seg.x].className = 'aspect-square rounded-sm bg-emerald-600';
    }
  }
  // player head
  if (inBounds(playerState.x, playerState.y)) {
    gridCells[playerState.y][playerState.x].className = 'aspect-square rounded-sm bg-snake';
  }
}

function inBounds(x, y) {
  return x >= 0 && y >= 0 && x < GRID_SIZE && y < GRID_SIZE;
}

const VRF_PROVIDER_ADDRESS = '0x15f542e25a4ce31481f986888c179b6e57412be340b8095f72f75a328fbb27b';

async function startGame(account, manifest) {
  // Get selected mode from select dropdown or global variable (default to Easy)
  const modeSelect = document.getElementById('ai-mode-select');
  const mode = modeSelect ? parseInt(modeSelect.value) : (typeof selectedMode !== 'undefined' ? selectedMode : 0);
  
  let action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  const tx = await account.execute([
    { contractAddress: VRF_PROVIDER_ADDRESS, entrypoint: 'request_random', calldata: [action_addr, '0', account.address] },
    { contractAddress: action_addr, entrypoint: 'start', calldata: [mode] },
  ]);
  console.log('Transaction sent:', tx);
  console.log('Starting game with AI mode:', mode, ['Easy', 'Medium', 'Hard'][mode]);
  
  // Disable mode select dropdown
  if (modeSelect) {
    modeSelect.disabled = true;
    console.log('Mode select disabled. Selected mode:', ['Easy', 'Medium', 'Hard'][mode]);
  }

  // Reset game state
  isEndingGame = false;
  gameActive = true;
  currentPlayerScore = 0;
  lastHighscoreUpdateScore = -1; // Reset so we can update highscore for new scores
  lastPlayerAlive = true; // Reset alive state tracking
  
  // Fetch highscore for the selected mode
  if (currentAccount && typeof fetchHighscoreForMode === 'function') {
    setTimeout(() => fetchHighscoreForMode(mode), 500); // Small delay to ensure state is ready
  }
  aiState = { x: 0, y: 0 };
  aiScore = 0;
  bodyPositions = [];
  prevHead = null;
  aiBodyPositions = [];
  aiPrevHead = null;
  aiLength = 1;
  aiFrozenUntil = 0;
  lastPlayerPowerKind = 0;
  aiPowerupKind = 0; // Reset AI powerup state
  aiDoublePointsUntil = 0;
  playerFrozenUntil = 0; // Reset player freeze state
  aiLastPowerupKey = ''; // Reset powerup tracking
  gamePaused = false;
  highscoreUpdateInProgress = false; // Reset highscore update flag
  
  // Show and enable pause button
  const pauseBtn = document.getElementById('pause-button');
  if (pauseBtn) {
    pauseBtn.classList.remove('hidden');
    pauseBtn.disabled = false;
    pauseBtn.textContent = '⏸️ Pause';
  }
  
  // Set AI speed based on mode: Easy=1200ms, Medium=900ms, Hard=450ms
  let aiSpeed = 900; // Default Medium
  if (mode === 0) {
    aiSpeed = 1200; // Easy - slower
    console.log('AI Mode: Easy (1200ms interval)');
  } else if (mode === 1) {
    aiSpeed = 900; // Medium
    console.log('AI Mode: Medium (900ms interval)');
  } else if (mode === 2) {
    aiSpeed = 450; // Hard - faster (reduced from 600ms)
    console.log('AI Mode: Hard (450ms interval, chases powerups)');
  }
  
  if (aiInterval) clearInterval(aiInterval);
  aiInterval = setInterval(() => {
    if (gameActive && !gamePaused) aiStep();
  }, aiSpeed);
  console.log('AI interval set to', aiSpeed, 'ms');
  // Periodic powerup spawns every 30s
  if (powerupInterval) clearInterval(powerupInterval);
  powerupInterval = setInterval(() => {
    if (gameActive && !gamePaused && currentAccount && currentManifest) {
      spawnPowerupTx(currentAccount, currentManifest).catch(() => {});
    }
  }, 30000);

  gameTimer = 120; // 2 minutes
  updateTimerHud();
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    if (!gameActive || gamePaused) return;
    gameTimer = Math.max(0, gameTimer - 1);
    updateTimerHud();
    if (gameTimer === 0) {
      gameActive = false;
      clearInterval(timerInterval);
      clearInterval(aiInterval);
      disableControls();
      // Determine winner when time runs out
      gameEndReason = 'timeout';
      const winner = currentPlayerScore > aiScore ? 'Player' : currentPlayerScore < aiScore ? 'AI' : 'Tie';
      endGame(winner, 'timeout');
    }
  }, 1000);
}

function updateTimerHud() {
  const t = document.getElementById('timer-display');
  if (t) t.innerHTML = `⏱️ Timer: <span class="text-pink-400">${gameTimer}s</span>`;
  const aiHud = document.getElementById('ai-display');
  if (aiHud) aiHud.innerHTML = `🤖 AI Score: <span class="text-pink-400">${aiScore}</span>`;
}

function disableControls() {
  // Controls disabled when game ends
}

function aiStep() {
  // Don't move if game is not active
  if (!gameActive || gamePaused) return;
  
  // Smart move towards apple avoiding self-collision
  if (Date.now() < aiFrozenUntil) return;
  
  // Get current mode from select dropdown or global variable (default to Easy)
  const modeSelect = document.getElementById('ai-mode-select');
  const currentMode = modeSelect ? parseInt(modeSelect.value) : (typeof selectedMode !== 'undefined' ? selectedMode : 0);
  
  // Hard mode (mode 2): Chase powerups if they're active and closer than apple
  let targetX = appleState.x;
  let targetY = appleState.y;
  let usePowerup = false;
  
  if (currentMode === 2 && powerState.active) {
    const appleDist = Math.abs(appleState.x - aiState.x) + Math.abs(appleState.y - aiState.y);
    const powerupDist = Math.abs(powerState.x - aiState.x) + Math.abs(powerState.y - aiState.y);
    
    // If powerup is closer or similar distance, prefer powerup
    if (powerupDist < appleDist + 2) {
      targetX = powerState.x;
      targetY = powerState.y;
      usePowerup = true;
    }
  }
  
  // If no apple and not using powerup, don't move
  if (!appleState.active && !usePowerup) return;
  
  const dx = targetX - aiState.x;
  const dy = targetY - aiState.y;
  
  // Helper to check if a position is safe (not in body and in bounds)
  const isSafe = (x, y) => {
    if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) return false;
    // Check against all body segments (excluding current head which will move)
    return !aiBodyPositions.some(seg => seg.x === x && seg.y === y);
  };
  
  // Calculate preferred next position toward target
  let nextX = aiState.x;
  let nextY = aiState.y;
  let moved = false;
  
  // Try to move toward target (prioritize larger axis)
  if (Math.abs(dx) > Math.abs(dy)) {
    nextX = aiState.x + Math.sign(dx);
    if (isSafe(nextX, aiState.y)) {
      aiState.x = nextX;
      moved = true;
    }
  } else if (dy !== 0) {
    nextY = aiState.y + Math.sign(dy);
    if (isSafe(aiState.x, nextY)) {
      aiState.y = nextY;
      moved = true;
    }
  }
  
  // If preferred move wasn't safe, try alternate axis
  if (!moved && dx !== 0) {
    nextX = aiState.x + Math.sign(dx);
    if (isSafe(nextX, aiState.y)) {
      aiState.x = nextX;
      moved = true;
    }
  }
  if (!moved && dy !== 0) {
    nextY = aiState.y + Math.sign(dy);
    if (isSafe(aiState.x, nextY)) {
      aiState.y = nextY;
      moved = true;
    }
  }
  
  // If still can't move toward target, try any safe direction
  if (!moved) {
    const directions = [
      { x: 1, y: 0 }, { x: -1, y: 0 },
      { x: 0, y: 1 }, { x: 0, y: -1 }
    ];
    // Shuffle to avoid predictable patterns
    for (const dir of directions.sort(() => Math.random() - 0.5)) {
      const testX = aiState.x + dir.x;
      const testY = aiState.y + dir.y;
      if (isSafe(testX, testY)) {
        aiState.x = testX;
        aiState.y = testY;
        moved = true;
        break;
      }
    }
  }
  
  // Check for AI wall collision - end game immediately if AI hits wall
  // This should never happen if isSafe works correctly, but safety check
  if (aiState.x < 0 || aiState.x >= GRID_SIZE || aiState.y < 0 || aiState.y >= GRID_SIZE) {
    // AI hit wall - player wins immediately
    aiScore = 0;
    updateTimerHud();
    if (gameActive) {
      endGame('Player', 'ai-wall');
    }
    return;
  }
  
  // Clamp to bounds (shouldn't be needed if isSafe works, but safety check)
  aiState.x = Math.max(0, Math.min(GRID_SIZE - 1, aiState.x));
  aiState.y = Math.max(0, Math.min(GRID_SIZE - 1, aiState.y));

  // Update AI trail with interpolation
  const pushAi = (sx, sy) => {
    aiBodyPositions.unshift({ x: sx, y: sy });
    if (aiBodyPositions.length > Math.max(1, aiLength)) {
      aiBodyPositions = aiBodyPositions.slice(0, aiLength);
    }
  };
  if (aiPrevHead) {
    let cx = aiPrevHead.x;
    let cy = aiPrevHead.y;
    while (cx !== aiState.x || cy !== aiState.y) {
      if (aiState.x > cx) cx += 1; else if (aiState.x < cx) cx -= 1; else if (aiState.y > cy) cy += 1; else if (aiState.y < cy) cy -= 1;
      pushAi(cx, cy);
    }
  } else {
    pushAi(aiState.x, aiState.y);
  }
  aiPrevHead = { x: aiState.x, y: aiState.y };

  // AI self-collision -> player wins
  if (aiBodyPositions.slice(1).some(seg => seg.x === aiState.x && seg.y === aiState.y)) {
    // Reset AI score to zero locally
    aiScore = 0;
    updateTimerHud();
    endGame('Player', 'ai-self-collision');
    return;
  }

  // Check if AI activates powerup (Hard mode only)
  if (currentMode === 2 && powerState.active && aiState.x === powerState.x && aiState.y === powerState.y) {
    // AI activates powerup - only once per powerup location
    const powerupKey = `${powerState.x},${powerState.y},${powerState.kind}`;
    if (aiLastPowerupKey !== powerupKey) {
      aiLastPowerupKey = powerupKey;
      const powerupKind = powerState.kind;
      if (powerupKind === 1) {
        // DoublePoints activated for AI
        aiPowerupKind = 1;
        aiDoublePointsUntil = Date.now() + 10000; // 10 seconds
        console.log('AI activated DoublePoints powerup - AI will get +20 per apple for 10 seconds');
        // Deactivate powerup visually
        powerState.active = false;
        // Also deactivate on-chain
        if (currentAccount && currentManifest) {
          despawnPowerupTx(currentAccount, currentManifest).catch(() => {});
        }
      } else if (powerupKind === 2) {
        // Freeze activated by AI - freezes the player!
        aiPowerupKind = 2;
        playerFrozenUntil = Date.now() + 10000; // Freeze player for 10 seconds
        console.log('AI activated Freeze powerup - Player is frozen for 10 seconds!');
        // Deactivate powerup visually
        powerState.active = false;
        // Also deactivate on-chain
        if (currentAccount && currentManifest) {
          despawnPowerupTx(currentAccount, currentManifest).catch(() => {});
        }
      }
    }
  }
  
  // Check if AI DoublePoints expired
  if (aiPowerupKind === 1 && Date.now() >= aiDoublePointsUntil) {
    aiPowerupKind = 0;
    aiDoublePointsUntil = 0;
    console.log('AI DoublePoints expired');
  }
  
  // Check if player freeze expired
  if (playerFrozenUntil > 0 && Date.now() >= playerFrozenUntil) {
    playerFrozenUntil = 0;
    console.log('Player freeze expired');
  }
  
  // Visual-only: if AI reaches apple, increment once per apple location
  if (aiState.x === appleState.x && aiState.y === appleState.y) {
    const key = `${appleState.x},${appleState.y}`;
    if (aiLastAppleKey !== key) {
      aiLastAppleKey = key;
      // Apply DoublePoints if active for AI
      const points = (aiPowerupKind === 1) ? 20 : 10;
      aiScore += points;
      aiLength += 1;
      updateTimerHud();
      console.log(`AI ate apple: +${points} points (DoublePoints: ${aiPowerupKind === 1})`);
      // Ask chain to respawn apple (VRF sandwich)
      if (currentAccount && currentManifest) {
        respawnAppleTx(currentAccount, currentManifest).catch(() => {});
      }
    }
  }

  renderScene();
}

async function move(account, manifest, direction) {
  if (!gameActive || gamePaused) return;
  
  // Check if player is frozen (by AI freeze powerup)
  if (playerFrozenUntil > 0 && Date.now() < playerFrozenUntil) {
    console.log('Player movement blocked - frozen by AI powerup!');
    return; // Don't allow movement when frozen
  }
  
  let calldata;

  // Direction enum order (Up=0, Down=1, Left=2, Right=3)
  switch (direction) {
    case 'up':
      calldata = ['0'];
      break;
    case 'down':
      calldata = ['1'];
      break;
    case 'left':
      calldata = ['2'];
      break;
    case 'right':
      calldata = ['3'];
      break;
  }

  const tx = await account.execute({
    contractAddress: manifest.contracts.find((contract) => contract.tag === ACTIONS_CONTRACT)
      .address,
    entrypoint: 'move',
    calldata: calldata,
  });

  console.log('Transaction sent:', tx);
  // Opportunistically try to eat (no-op on-chain if not on apple)
  await eatAppleTx(account, manifest);
  // Opportunistically try to activate powerup (no-op on-chain if not on powerup)
  await activatePower(account, manifest);
}

async function activatePower(account, manifest) {
  const tx = await account.execute({
    contractAddress: manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address,
    entrypoint: 'activate_powerup',
    calldata: [],
  });
  console.log('Transaction sent:', tx);
}

async function eatAppleTx(account, manifest) {
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  try {
    const tx = await account.execute([
      { contractAddress: VRF_PROVIDER_ADDRESS, entrypoint: 'request_random', calldata: [action_addr, '0', account.address] },
      { contractAddress: action_addr, entrypoint: 'eat_apple', calldata: [] },
    ]);
    console.log('Transaction sent:', tx);
  } catch (e) {
    console.warn('eat_apple failed or not applicable', e);
  }
}

function initGame(account, manifest, torii) {
  buildGrid();
  currentAccount = account;
  currentManifest = manifest;
  
  // Initialize highscore display (will be updated from on-chain data)
  highscore = 0;
  updateHighscoreDisplay();

  document.getElementById('start-button').onclick = async () => {
    await startGame(account, manifest);
  };

  window.addEventListener('keydown', async (e) => {
    if (!gameActive || gameTimer === 0 || gamePaused) return;
    
    // Check if player is frozen
    if (playerFrozenUntil > 0 && Date.now() < playerFrozenUntil) {
      // Show visual feedback that player is frozen
      console.log('Movement blocked - you are frozen by AI!');
      return;
    }
    
    const k = e.key.toLowerCase();
    if (k === 'arrowup' || k === 'w') return move(account, manifest, 'up');
    if (k === 'arrowdown' || k === 's') return move(account, manifest, 'down');
    if (k === 'arrowleft' || k === 'a') return move(account, manifest, 'left');
    if (k === 'arrowright' || k === 'd') return move(account, manifest, 'right');
    // Spacebar to pause/resume
    if (k === ' ') {
      e.preventDefault();
      if (gamePaused) {
        resumeGame();
      } else {
        pauseGame();
      }
    }
  });
  
  // Pause button click handler
  document.getElementById('pause-button').onclick = () => {
    if (gamePaused) {
      resumeGame();
    } else {
      pauseGame();
    }
  };
}

function pauseGame() {
  if (!gameActive || gamePaused) return;
  
  gamePaused = true;
  const pauseBtn = document.getElementById('pause-button');
  if (pauseBtn) {
    pauseBtn.textContent = '▶️ Resume';
    pauseBtn.classList.remove('bg-yellow-600', 'hover:bg-yellow-700');
    pauseBtn.classList.add('bg-green-600', 'hover:bg-green-700');
  }
  
  // Update status display
  const statusEl = document.getElementById('status-display');
  if (statusEl) {
    statusEl.innerHTML = `🎮 Status: <span class="text-yellow-400">Paused</span>`;
  }
  
  console.log('Game paused');
}

function resumeGame() {
  if (!gameActive || !gamePaused) return;
  
  gamePaused = false;
  const pauseBtn = document.getElementById('pause-button');
  if (pauseBtn) {
    pauseBtn.textContent = '⏸️ Pause';
    pauseBtn.classList.remove('bg-green-600', 'hover:bg-green-700');
    pauseBtn.classList.add('bg-yellow-600', 'hover:bg-yellow-700');
  }
  
  // Update status display (check for freeze first)
  const statusEl = document.getElementById('status-display');
  if (statusEl) {
    if (playerFrozenUntil > 0 && Date.now() < playerFrozenUntil) {
      const remaining = Math.ceil((playerFrozenUntil - Date.now()) / 1000);
      statusEl.innerHTML = `🎮 Status: <span class="text-red-400">🧊 Frozen by AI! (${remaining}s)</span>`;
    } else {
      statusEl.innerHTML = `🎮 Status: <span class="text-green-400">Playing</span>`;
    }
  }
  
  console.log('Game resumed');
}

let isEndingGame = false;

let highscoreUpdateInProgress = false; // Track if highscore update is already in progress

async function endGame(winner, reason = '') {
  // Prevent multiple calls
  if (isEndingGame) return;
  isEndingGame = true;
  
  gameActive = false;
  gamePaused = false; // Ensure not paused when game ends
  if (timerInterval) clearInterval(timerInterval);
  if (aiInterval) clearInterval(aiInterval);
  if (powerupInterval) clearInterval(powerupInterval);
  if (powerupDespawnTimer) clearTimeout(powerupDespawnTimer);
  if (doublePointsTimer) clearInterval(doublePointsTimer);
  // Reset AI and player powerup states
  aiPowerupKind = 0;
  aiDoublePointsUntil = 0;
  playerFrozenUntil = 0;
  aiLastPowerupKey = '';
  disableControls();
  
  // Update status display to clear freeze message
  const statusEl = document.getElementById('status-display');
  if (statusEl && !gameActive) {
    statusEl.innerHTML = `🎮 Status: <span class="text-red-400">Game Over</span>`;
  }
  
  // Re-enable mode select dropdown
  const modeSelect = document.getElementById('ai-mode-select');
  if (modeSelect) {
    modeSelect.disabled = false;
  }
  
  // Hide pause button
  const pauseBtn = document.getElementById('pause-button');
  if (pauseBtn) {
    pauseBtn.classList.add('hidden');
    pauseBtn.disabled = true;
  }
  
  let finalScore = currentPlayerScore;
  let shouldDoubleScore = false;
  
  // If player wins, double the score and update highscore immediately
  if (winner === 'Player' && currentAccount && currentManifest && finalScore > 0) {
    shouldDoubleScore = true;
    // Double score on-chain (this also updates highscore and leaderboard automatically)
    const action_addr = currentManifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
    try {
      await currentAccount.execute({
        contractAddress: action_addr,
        entrypoint: 'double_score_on_win',
        calldata: [],
      });
      // Wait for state to update from Torii, then use doubled score
      // The on-chain double_score_on_win already doubles the score and updates highscore/leaderboard
      await new Promise(resolve => setTimeout(resolve, 1500)); // Wait 1.5s for Torii to sync
      
      // Try to read updated score from on-chain state (via Torii subscription will update it)
      // For now, just double locally for display - Torii will update the actual state
      finalScore = finalScore * 2;
      console.log('Score doubled on win, new score:', finalScore);
      
      // Fetch updated highscore for current mode after score doubling
      const modeSelect = document.getElementById('ai-mode-select');
      const currentMode = modeSelect ? parseInt(modeSelect.value) : 0;
      setTimeout(() => {
        if (typeof fetchHighscoreForMode === 'function') {
          fetchHighscoreForMode(currentMode);
        }
      }, 2000);
      
      // Refresh leaderboard if it's open (give Torii time to sync)
      if (typeof window !== 'undefined' && typeof window.fetchLeaderboard === 'function') {
        setTimeout(() => {
          try {
            console.log('Refreshing leaderboard after score double...');
            window.fetchLeaderboard();
          } catch (e) {
            console.warn('Failed to refresh leaderboard after win:', e);
          }
        }, 2500);
      }
    } catch (err) {
      console.error('Failed to double score on win:', err);
      // Continue with original score if doubling fails
    }
  } else if (winner !== 'Player' && !highscoreUpdateInProgress && currentAccount && currentManifest && finalScore > 0) {
    // Update highscore for losses/timeouts if score > 0
    highscoreUpdateInProgress = true;
    updateHighscoreTx(currentAccount, currentManifest).then(() => {
      highscoreUpdateInProgress = false;
      // Fetch updated highscore for current mode
      const modeSelect = document.getElementById('ai-mode-select');
      const currentMode = modeSelect ? parseInt(modeSelect.value) : 0;
      setTimeout(() => {
        if (typeof fetchHighscoreForMode === 'function') {
          fetchHighscoreForMode(currentMode);
        }
      }, 1500);
    }).catch(err => {
      console.error('Failed to update highscore in endGame:', err);
      highscoreUpdateInProgress = false;
    });
  }
  
  // Show winner popup with congratulatory message
  const modal = document.getElementById('winner-modal');
  const title = document.getElementById('winner-title');
  const body = document.getElementById('winner-body');
  
  if (modal && title && body) {
    let titleText = '';
    let bodyContent = '';
    let reasonText = '';
    
    // Format reason text
    if (reason === 'wall') {
      reasonText = '<div class="text-red-400 text-sm mb-2">💥 You hit a wall!</div>';
    } else if (reason === 'self-collision') {
      reasonText = '<div class="text-red-400 text-sm mb-2">💥 You hit yourself!</div>';
    } else if (reason === 'timeout') {
      reasonText = '<div class="text-blue-400 text-sm mb-2">⏱️ Time ran out!</div>';
    }
    
    if (winner === 'Player') {
      const isNewHighscore = finalScore > highscore;
      titleText = `🎉 Congratulations! 🎉`;
      bodyContent = `
        <div class="text-green-400 font-bold text-lg mb-2">You Won!</div>
        ${shouldDoubleScore ? '<div class="text-yellow-400 text-sm mb-2">✨ Score doubled!</div>' : ''}
        <div>Your Score: <span class="text-pink-400 font-bold">${finalScore}</span></div>
        <div>AI Score: <span class="text-pink-400">${aiScore}</span></div>
        ${isNewHighscore ? `<div class="mb-2">🏆 <span class="text-yellow-400 font-bold">New Highscore: ${finalScore}</span></div>` : `<div class="mt-2">🏆 Highscore: <span class="text-yellow-400">${highscore}</span></div>`}
        <div class="mt-2 text-sm text-slate-400">Amazing performance! Keep playing to beat your record!</div>
      `;
    } else if (winner === 'AI') {
      titleText = `Game Over`;
      bodyContent = `
        <div class="text-red-400 font-bold text-lg mb-2">AI Won</div>
        ${reasonText}
        <div>Your Score: <span class="text-pink-400">${finalScore}</span></div>
        <div>AI Score: <span class="text-pink-400">${aiScore}</span></div>
        <div class="mt-2">🏆 Highscore: <span class="text-yellow-400">${highscore}</span></div>
        <div class="mt-2 text-sm text-slate-400">Better luck next time! Keep practicing!</div>
      `;
    } else { // Tie
      titleText = `It's a Tie!`;
      bodyContent = `
        <div class="text-blue-400 font-bold text-lg mb-2">Draw Game</div>
        ${reasonText || '<div class="text-blue-400 text-sm mb-2">⏱️ Time ran out!</div>'}
        <div>Your Score: <span class="text-pink-400">${finalScore}</span></div>
        <div>AI Score: <span class="text-pink-400">${aiScore}</span></div>
        <div class="mt-2">🏆 Highscore: <span class="text-yellow-400">${highscore}</span></div>
        <div class="mt-2 text-sm text-slate-400">Great game! Try again to win!</div>
      `;
    }
    
    title.textContent = titleText;
    body.innerHTML = bodyContent;
    
    // Show modal
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    
    // Close button handler
    const closeBtn = document.getElementById('close-modal');
    if (closeBtn) {
      closeBtn.onclick = () => {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
      };
    }
    
    // Also close on Escape key
    const handleEscape = (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
        document.removeEventListener('keydown', handleEscape);
      }
    };
    document.addEventListener('keydown', handleEscape);
  }
}

async function respawnAppleTx(account, manifest) {
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  try {
    const tx = await account.execute([
      { contractAddress: VRF_PROVIDER_ADDRESS, entrypoint: 'request_random', calldata: [action_addr, '0', account.address] },
      { contractAddress: action_addr, entrypoint: 'respawn_apple', calldata: [] },
    ]);
    console.log('Transaction sent:', tx);
  } catch (e) {
    console.warn('respawn_apple failed', e);
  }
}

export { initGame, updateFromEntitiesData };

async function resetMyScoreTx(account, manifest) {
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  try {
    const tx = await account.execute({
      contractAddress: action_addr,
      entrypoint: 'reset_my_score',
      calldata: [],
    });
    console.log('Transaction sent:', tx);
  } catch (e) {
    console.warn('reset_my_score failed', e);
  }
}

let powerupInterval = null;
async function spawnPowerupTx(account, manifest) {
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  try {
    const tx = await account.execute([
      { contractAddress: VRF_PROVIDER_ADDRESS, entrypoint: 'request_random', calldata: [action_addr, '0', account.address] },
      { contractAddress: action_addr, entrypoint: 'spawn_powerup', calldata: [] },
    ]);
    console.log('Transaction sent:', tx);
  } catch (e) {
    console.warn('spawn_powerup failed', e);
  }
}

async function despawnPowerupTx(account, manifest) {
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  try {
    const tx = await account.execute({
      contractAddress: action_addr,
      entrypoint: 'despawn_powerup',
      calldata: [],
    });
    console.log('Transaction sent:', tx);
  } catch (e) {
    console.warn('despawn_powerup failed', e);
  }
}

async function clearPowerupTx(account, manifest) {
  const action_addr = manifest.contracts.find((c) => c.tag === ACTIONS_CONTRACT).address;
  try {
    const tx = await account.execute({
      contractAddress: action_addr,
      entrypoint: 'clear_powerup',
      calldata: [],
    });
    console.log('Powerup cleared on-chain:', tx);
  } catch (e) {
    console.warn('clear_powerup failed', e);
  }
}
