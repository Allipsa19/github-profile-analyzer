import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import { localDb } from './src/db/localDb.ts';
import { GitHubUserResponse, GitHubRepoResponse } from './src/types.ts';

// Load environmental parameters
import 'dotenv/config';

const app = express();
const PORT = 3000;

// Standard JSON body parses
app.use(express.json());

/**
 * GEMINI API INITIALIZATION
 * Setting recommended headers for telemetry and safe fallback if key is missing
 */
const geminiApiKey = process.env.GEMINI_API_KEY;
let ai: GoogleGenAI | null = null;
if (geminiApiKey) {
  ai = new GoogleGenAI({
    apiKey: geminiApiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
} else {
  console.warn('GEMINI_API_KEY is not defined in environment variables. AI-generated developer personas will fall back to static templates.');
}

// GitHub API config supporting optional authorization token to prevent rate-limit starvation
const githubHeaders = {
  'User-Agent': 'GitHub-Profile-Analyzer-API',
  'Accept': 'application/vnd.github.v3+json',
  ...(process.env.GITHUB_TOKEN ? { 'Authorization': `token ${process.env.GITHUB_TOKEN}` } : {})
};

/**
 * =====================================================================
 * EXPRESS API CONTROLLERS
 * =====================================================================
 */

/**
 * GET /api/profiles
 * Fetches all analyzed profile records stored in the database.
 */
app.get('/api/profiles', async (req, res) => {
  try {
    const list = localDb.getAllProfiles();
    return res.json({ success: true, count: list.length, data: list });
  } catch (error: any) {
    console.error('API Error in GET /api/profiles:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to retrieve stored profiles.' });
  }
});

/**
 * GET /api/profiles/:username
 * Fetches a single specific profile's detailed relational graph.
 */
app.get('/api/profiles/:username', async (req, res) => {
  const { username } = req.params;
  if (!username) {
    return res.status(400).json({ success: false, error: 'Username parameter is required.' });
  }

  try {
    const details = localDb.getProfileDetails(username);
    if (!details) {
      return res.status(404).json({ success: false, error: `Profile for user '${username}' not found in database.` });
    }
    return res.json({ success: true, data: details });
  } catch (error: any) {
    console.error(`API Error in GET /api/profiles/${username}:`, error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to fetch profile details.' });
  }
});

/**
 * DELETE /api/profiles/:username
 * Deletes a stored profile and cascade cleans up child tables
 */
app.delete('/api/profiles/:username', async (req, res) => {
  const { username } = req.params;
  if (!username) {
    return res.status(400).json({ success: false, error: 'Username parameter is required.' });
  }

  try {
    const deleted = localDb.deleteProfile(username);
    if (!deleted) {
      return res.status(404).json({ success: false, error: `Profile '${username}' was not found in the datastore.` });
    }
    return res.json({ success: true, message: `Profile '${username}' deleted successfully.` });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message || 'Failed to remove profile.' });
  }
});

/**
 * POST /api/analyze
 * Fetches real-time profiles and repos from GitHub Public API,
 * calculates language metrics, generates interactive Gemini AI developer personas,
 * and executes local relational insertions.
 */
app.post('/api/analyze', async (req, res) => {
  const { username } = req.body;
  
  if (!username || typeof username !== 'string' || username.trim().length === 0) {
    return res.status(400).json({ success: false, error: 'A valid GitHub username is required in the request body.' });
  }

  const normUsername = username.trim();

  try {
    // 1. Fetch user profile from GitHub API
    const userUrl = `https://api.github.com/users/${normUsername}`;
    const userRes = await fetch(userUrl, { headers: githubHeaders });

    if (userRes.status === 404) {
      return res.status(404).json({ success: false, error: `GitHub user '${normUsername}' was not found.` });
    }
    if (!userRes.ok) {
      const errText = await userRes.text();
      return res.status(userRes.status).json({ 
        success: false, 
        error: `GitHub API error holding profile: ${userRes.statusText || 'Unknown'}`,
        details: errText 
      });
    }

    const userData = (await userRes.json()) as GitHubUserResponse;

    // 2. Fetch public repository lists from GitHub (gets top 100 repositories by default)
    const reposUrl = `https://api.github.com/users/${normUsername}/repos?per_page=100&sort=updated`;
    const reposRes = await fetch(reposUrl, { headers: githubHeaders });
    
    let reposData: GitHubRepoResponse[] = [];
    if (reposRes.ok) {
      reposData = (await reposRes.json()) as GitHubRepoResponse[];
    } else {
      console.warn(`Could not complete repositories fetch for ${normUsername}. Falling back to empty repository set.`);
    }

    // 3. Core Enhancement A: Language and Popularity Distribution Analysis
    let totalStars = 0;
    const languageFrequency: Record<string, number> = {};
    let codeSizeSum = 0;

    reposData.forEach((repo) => {
      totalStars += repo.stargazers_count;
      codeSizeSum += repo.size;
      if (repo.language) {
        languageFrequency[repo.language] = (languageFrequency[repo.language] || 0) + 1;
      }
    });

    const totalRepoWithLanguage = Object.values(languageFrequency).reduce((a, b) => a + b, 0);
    const calculatedLanguages: { language_name: string; percentage: number }[] = [];

    if (totalRepoWithLanguage > 0) {
      Object.entries(languageFrequency).forEach(([lang, count]) => {
        const pct = parseFloat(((count / totalRepoWithLanguage) * 100).toFixed(2));
        calculatedLanguages.push({
          language_name: lang,
          percentage: pct
        });
      });
      // Sort language metrics by representation percentage descending
      calculatedLanguages.sort((a, b) => b.percentage - a.percentage);
    } else {
      calculatedLanguages.push({ language_name: 'None', percentage: 100.0 });
    }

    // Format top repos for the Gemini AI context to maintain tight token bounds
    const topReposSummary = reposData
      .slice(0, 15) // Top 15 repos
      .map((r) => `- ${r.name}: Primary Language: ${r.language || 'Unknown'}. Stars: ${r.stargazers_count}. Size: ${r.size}KB. Description: ${r.description || 'No description'}.`)
      .join('\n');

    // 4. Core Enhancement B: Gemini AI Developer Persona & Strategic Review Report
    let personaJson = '';
    if (ai) {
      try {
        const promptText = `
        Analyze this GitHub profile and repository metadata:
        Username: ${userData.login}
        Display Name: ${userData.name || 'Not provided'}
        Bio: ${userData.bio || 'Not provided'}
        Location: ${userData.location || 'Not provided'}
        Company: ${userData.company || 'Not provided'}
        Public Repositories: ${userData.public_repos}
        Followers: ${userData.followers}
        Following: ${userData.following}
        Total Stars Collected on top repos: ${totalStars}
        Language distribution profile count: ${JSON.stringify(languageFrequency)}

        Key Repositories Summary:
        ${topReposSummary || 'No public repositories found.'}

        Generate an exceptionally creative, constructive, and accurate professional developer assessment.
        Expose details structured strictly in JSON matching the exact schema definition.
        `;

        const geminiRes = await ai.models.generateContent({
          model: 'gemini-3.5-flash',
          contents: promptText,
          config: {
            systemInstruction: 'You are an elite Tech Architect and veteran GitHub Code Reviewer. You analyze developer history and profiles, delivering witty, highly detailed, deeply insightful, and constructive developer personality bios. Balance accurate coding observations with a lighthearted fun technical review.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                archetype: {
                  type: Type.STRING,
                  description: 'A catchy professional or creative title for this developer, e.g., "The Polyglot Systems Architect" or "TypeScript UI Specialist".'
                },
                technicalSummary: {
                  type: Type.STRING,
                  description: 'A short 2-to-3 sentence professional summary highlighting their core competencies and workflow styles based on the programming languages and repositories.'
                },
                strengths: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'An array of exactly three constructive technical strengths demonstrated on their profile.'
                },
                areasForGrowth: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'An array of exactly two specific and actionable technical domains or practices they can grow into next.'
                },
                advice: {
                  type: Type.STRING,
                  description: 'A dedicated block of concrete career and profile styling advice.'
                },
                funReview: {
                  type: Type.STRING,
                  description: 'A hilarious, witty, lighthearted developer peer review that analyzes their habits based on language representation, repository descriptions, or styling choices.'
                }
              },
              required: ['archetype', 'technicalSummary', 'strengths', 'areasForGrowth', 'advice', 'funReview']
            }
          }
        });

        personaJson = geminiRes.text?.trim() || '';
      } catch (gem_err) {
        console.error('Gemini content generation failed, creating baseline report:', gem_err);
        personaJson = createFallbackPersona(userData, totalStars, calculatedLanguages);
      }
    } else {
      personaJson = createFallbackPersona(userData, totalStars, calculatedLanguages);
    }

    // 5. Build DB profiles payload
    const dbProfileInput = {
      username: userData.login,
      name: userData.name,
      avatar_url: userData.avatar_url,
      bio: userData.bio,
      location: userData.location,
      blog: userData.blog,
      company: userData.company,
      public_repos: userData.public_repos,
      followers: userData.followers,
      following: userData.following,
      total_stars: totalStars,
      developer_persona: personaJson
    };

    // Build Repos child inputs
    const dbReposInput = reposData.map((repo) => ({
      name: repo.name,
      description: repo.description,
      html_url: repo.html_url,
      language: repo.language,
      stars: repo.stargazers_count,
      forks: repo.forks_count,
      size: repo.size,
      created_at: repo.created_at
    }));

    // Build Languages child inputs
    const dbLanguagesInput = calculatedLanguages.map((lang) => ({
      language_name: lang.language_name,
      percentage: lang.percentage
    }));

    // 6. SQL insert/upsert in a database transaction
    const savedDetails = localDb.saveProfileInsights(dbProfileInput, dbReposInput, dbLanguagesInput);

    return res.json({
      success: true,
      message: `Successfully analyzed and stored GitHub profile information for '${normUsername}'.`,
      data: savedDetails
    });

  } catch (error: any) {
    console.error(`API Error in POST /api/analyze for ${normUsername}:`, error);
    return res.status(500).json({ 
      success: false, 
      error: 'An internal server-side processing error occurred while analyzing the profile.', 
      details: error.message 
    });
  }
});

/**
 * HELPER: Simple static fallback persona in case of network timeouts or missing API key
 */
function createFallbackPersona(userData: GitHubUserResponse, stars: number, languages: { language_name: string }[]): string {
  const topLang = languages[0]?.language_name || 'JavaScript';
  const reportObj = {
    archetype: `${topLang} Developer`,
    technicalSummary: `${userData.name || userData.login} is active on GitHub with ${userData.public_repos} public projects, focusing primarily on codebase management involving ${topLang}.`,
    strengths: [
      `Maintains ${userData.public_repos} projects in public repositories`,
      `Established profile with ${userData.followers} community followers`,
      `Demonstrates clear competency in ${topLang} workflow structures`
    ],
    areasForGrowth: [
      'Further amplify contribution streaks and active branching',
      'Increase repository diversity by integrating multi-layered automated tests'
    ],
    advice: `Incorporate robust descriptive READMEs on top repositories to boost overall star count, currently accumulating ${stars} total stargazers.`,
    funReview: `With a star count of ${stars} and focusing primarily on ${topLang}, this dev stands proud! Let's build, deploy, and keep pushing those commits!`
  };
  return JSON.stringify(reportObj);
}


/**
 * =====================================================================
 * VITE ENVIRONMENT SERVING PIPELINE
 * =====================================================================
 */
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server successfully listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
