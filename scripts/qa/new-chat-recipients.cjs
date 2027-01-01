// Offline Chromium regression: run from the task worktree with node scripts/qa/new-chat-recipients.cjs.
const root = process.cwd(),
  modules = root + '/node_modules',
  esbuild = require(modules + '/esbuild'),
  { chromium } = require(modules + '/playwright'),
  assert = require('node:assert/strict');
const panel = 'src/features/ai-chat/components/AIChatPanel';
const mocks = {
  LanguageContext: "export const useLanguage=()=>({t:k=>k.endsWith('.newChat')?'Новый чат':k})",
  logger: 'export const logger=console',
  useToast: 'export const showToast=()=>{}',
  AIChatContext: `import {useState} from 'react'; const noop=()=>{},agent={id:9,name:'A'}; export function useAIChat(){const [id,set]=useState(location.pathname==='/agent'?201:null);return {isOpen:true,openChat:noop,currentConversationId:id,setCurrentConversationId:set,createNewConversation:async()=>set(null),currentAgent:location.pathname==='/agent'?agent:null,spaceId:11,loadAgents:noop,loadConversations:noop,agents:[],conversations:[],messages:[],selectConversation:async id=>({title:'group',id})}}`,
  apiClient: `export const apiClient={
    get:async path=>{
      if(path.includes('/messages?')) return {data:{
        messages:path.startsWith('/chat/conversations/201/')?[{id:0,content:'old'}]:[],hasMore:false
      }};
      const id=Number(path.split('/').pop());
      if(id!==201) return {data:{id,space_id:11}};
      if(location.pathname==='/loading'||location.search.includes('cached'))
        await new Promise(resolve=>{window.finishLoading=resolve});
      const ids=location.pathname==='/user'?[1,7]:[1,7,8];
      return {data:{id:location.pathname==='/stale'?200:id,space_id:11,bound_table_id:1708,bound_row_id:12,
        participants:ids.map(user_id=>({user_id,name:'u'+user_id}))}};
    },
    post:async (path,body)=>{
      if(!path.endsWith('/read')) window.events.push({path,body});
      return {success:true,data:{id:302}};
    }
  }`,
  authStore:
    'const state={user:{id:1}};export const useAuthStore=Object.assign(fn=>fn(state),{getState:()=>state})',
  spacesStore: 'export const useCurrentSpace=()=>({id:11})',
  useSpaceAccessLevel:
    'export const useSpaceAccessLevelSync=()=>null,hasPrivilegedAccess=()=>false',
  useDataQueries:
    'export const useDataQueries=()=>({inboxConversations:[],users:[],refetchUnread:()=>{}})',
  useChatMutations:
    'export const useChatMutations=()=>({sendUserMessageMutation:{mutateAsync:async sent=>window.events.push({sent})}})',
  useInflightAgents:
    'export const FEATURE_MULTI_AGENT_PRESENCE_V2=false,useInflightAgents=()=>({agents:[]})',
  InvocationPills: 'export const PILL_INSERT_EVENT="pill"',
  RowBindingV2: 'export const boundRowToAttachment=x=>x',
  filesApi:
    "export const filesApi={upload:async (files,opts)=>{window.events.push({upload:opts});return [{id:10,url:'/file'}]}}",
  Avatar: 'export const Avatar=()=>null'
};
for (const name of [
  'useChatAgentSettings',
  'useDataSourceConfig',
  'useVoiceMessage',
  'useConversationSSE',
  'useScheduledMessages',
  'usePanelContentWiring',
  'useResizeHandlers',
  'useScrollManagement',
  'useChatSearch'
])
  mocks[name] = 'export const ' + name + '=()=>({})';
const entry = `
import React from 'react';import {createRoot} from 'react-dom/client';import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
import {useAIChatPanelLogic} from './${panel}/hooks/useAIChatPanelLogic'
import {ChatPanelToolbar} from './${panel}/components/ChatHeader/ChatHeaderFull'
window.events=[]
const client=new QueryClient()
if(location.search.includes('cached')) client.setQueryData(['conversation',201],{
  id:201,space_id:11,participants:[1,7,6].map(user_id=>({user_id,name:'u'+user_id}))
},{updatedAt:Date.now()-60000})
function Fixture(){
const s=useAIChatPanelLogic(),type=location.pathname.slice(1)
return <><button onClick={()=>{s.setChatPartner(type==='user'?{type,id:7,name:'u7'}:{type:'group',id:201,name:'G',participants:(type==='changed'?[7,6]:[7,8]).map(id=>({id,name:'u'+id,type:'user'}))});s.setUserConversationId(201)}}>Open</button>
<ChatPanelToolbar {...s} togglePanel={s.setActivePanel}/>
<button onClick={()=>window.finishLoading()}>Finish loading</button>
<output>{JSON.stringify({id:s.userConversationId??s.currentConversationId,rows:s.boundRows.length,count:s.displayMessages.length,people:s.chatParticipants.map(p=>p.id),file:s.attachments[0]?.name,error:s.localError})}</output>
<textarea value={s.inputValue} onChange={e=>s.setInputValue(e.target.value)}/><input type="file" onChange={s.events.handleFileSelect}/><button onClick={s.events.handleSubmit}>Send</button></>}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><Fixture/></QueryClientProvider>)`;
(async () => {
  const js = (
    await esbuild.build({
      write: false,
      bundle: true,
      jsx: 'automatic',
      stdin: { contents: entry, resolveDir: root, loader: 'tsx' },
      nodePaths: [modules],
      alias: { '@': root + '/src' },
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'fixture',
          setup(b) {
            b.onResolve({ filter: /.*/ }, (a) => {
              const n = a.path.split('/').pop();
              if (mocks[n]) return { path: n, namespace: 'mock' };
            });
            b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({
              contents: mocks[a.path],
              resolveDir: root
            }));
          }
        }
      ]
    })
  ).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1440, 390])
      for (const withFile of [false, true])
        for (const type of ['link', 'changed', 'group', 'user', 'loading', 'stale', 'link-cached', 'changed-cached']) {
          const page = await browser.newPage({ viewport: { width, height: 900 } }),
            errors = [];
          page.setDefaultTimeout(4000);
          page.on('pageerror', (e) => errors.push(e.message));
          page.on('console', (m) => {
            if (m.type() === 'error') errors.push(m.text());
          });
          await page.route('**/*', (r) => {
            const url = new URL(r.request().url());
            if (url.origin !== 'http://localhost') return r.abort();
            return r.fulfill(
              url.pathname === '/app.js'
                ? { contentType: 'text/javascript', body: js }
                : {
                    contentType: 'text/html',
                    body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/app.js"></script>'
                  }
            );
          });
          const cached = type.endsWith('-cached');
          const route = type.split('-')[0];
          const url = new URL('http://localhost/' + route);
          if (route === 'link') url.searchParams.set('chat', '201');
          if (cached) url.searchParams.set('cached', '1');
          await page.goto(url.href);
          if (route !== 'link') await page.getByText('Open', { exact: true }).click();
          if (cached || type === 'loading') await page.waitForFunction(() => !!window.finishLoading);
          if (!['loading', 'stale'].includes(type))
            await page.waitForFunction(
              () => JSON.parse(document.querySelector('output').innerText).people.length > 0
            );
          const before = JSON.parse(await page.locator('output').innerText());
          await page.locator('textarea').fill('qa27485');
          if (withFile)
            await page
              .locator('input[type=file]')
              .setInputFiles({
                name: 'draft.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('draft')
              });
          const newChat = page.getByRole('button', { name: 'Новый чат', exact: true });
          await newChat.press('Space');
          let after = JSON.parse(await page.locator('output').innerText());
          assert.equal(await page.locator('textarea').inputValue(), 'qa27485');
          if (withFile) assert.equal(after.file, 'draft.txt');
          if (cached || ['loading', 'stale'].includes(type)) {
            assert.equal(after.id, 201);
            assert.equal(after.error, 'aiChat.ui.loadingParticipants');
            assert.deepEqual(await page.evaluate(() => window.events), []);
            assert.deepEqual(errors, []);
            if (!cached) {
              console.log(JSON.stringify({ type, width, withFile, guard: 'PASS' }));
              await page.close();
              continue;
            }
            assert.deepEqual(before.people, [7, 6]);
            await page.getByText('Finish loading', { exact: true }).click();
            await page.waitForFunction(() => JSON.parse(document.querySelector('output').innerText).people.includes(8));
            await newChat.press('Space');
            after = JSON.parse(await page.locator('output').innerText());
            assert.equal(await page.locator('textarea').inputValue(), 'qa27485');
            if (withFile) assert.equal(after.file, 'draft.txt');
          }
          assert.equal(after.id, null);
          assert.equal(after.rows, 0);
          assert.equal(after.count, 0);
          await page.getByText('Send', { exact: true }).click();
          await page.waitForFunction(() => window.events.some((x) => x.sent));
          const events = await page.evaluate(() => window.events);
          assert.deepEqual(
            events.find((e) => e.path === '/chat/conversations').body.participant_ids,
            type === 'user' ? [7] : [7, 8]
          );
          const { sent } = events.find((e) => e.sent);
          assert.equal(sent.conversationId, 302);
          assert.equal(sent.content, 'qa27485');
          if (withFile) {
            assert.equal(events.find((e) => e.upload).upload.conversationId, 302);
            assert.equal(sent.attachments[0].name, 'draft.txt');
          }
          assert.deepEqual(errors, []);
          console.log(JSON.stringify({ type, width, withFile, before, after, events, errors }));
          await page.close();
        }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
