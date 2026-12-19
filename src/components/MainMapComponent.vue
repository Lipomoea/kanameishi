<template>
    <div class="outer">
        <div class="container" :class="{ 'drawer-open': isDrawerOpen }" :style="{ '--drawer-width': `${drawerWidth}px` }">
            <div class="mapContainer">
                <div id="mainMap" @wheel.passive="handleManual" @dblclick="handleManual"></div>
                <div class="eewList">
                    <div class="event" v-for="(event, index) of currentEewInfoItems" :key="index" v-show="menuId != 'eqlists'">
                        <div class="eew">
                            <div class="bar" :class="getBarClass(event)">
                                <div><WarnTriangleFilled style="width: 1em; height: 1em; margin-right: 0.25em;" />{{ event.eqMessage.titleText + ' ' + event.eqMessage.reportNumText }}</div>
                                <div v-show="activeEewList.length > 1">{{ activeEewList.findIndex(e => e == event) + 1 }}/{{ activeEewList.length }}</div>
                            </div>
                            <div class="info" @click="() => {
                                event.handleClick();
                                infoPageCounter = infoPageCounter - infoPageCounter % 10;
                            }">
                                <div class="background" :class="event.eqMessage.className"></div>
                                <div v-if="event.eqMessage.useShindo" class="intensity" :class="event.eqMessage.className">
                                    <div class="intensity-title">{{ event.eqMessage.intTitle || '推定最大震度' }}</div>
                                    <div :class="formatShindo(event.eqMessage.maxIntensity) != '?'?'shindo':'csis'">
                                        {{ formatShindo(event.eqMessage.maxIntensity) }}
                                    </div>
                                </div>
                                <div v-else class="intensity" :class="event.eqMessage.className">
                                    <div class="intensity-title">{{ event.eqMessage.intTitle || '预估最大烈度' }}</div>
                                    <div class="csis" :class="{
                                        'roman': settingsStore.mainSettings.useRomanCsis,
                                        'scale-75': event.eqMessage.maxIntensity == '8',
                                        'scale-9': event.eqMessage.maxIntensity == '7' || event.eqMessage.maxIntensity == '12'
                                    }">
                                        {{ formatCsis(event.eqMessage.maxIntensity) }}
                                    </div>
                                </div>
                                <div class="right">
                                    <ScrollingText class="location" :text="event.eqMessage.hypocenter" />
                                    <div class="time">{{ event.eqMessage.originTime + ` (${formatTimeZone(event.eqMessage.timeZone)})` }}</div>
                                    <div class="bottom">
                                        <div class="magnitude">{{ event.eqMessage.assumptionText || (event.eqMessage.magnitude == null ? '規模 調査中' : formatMagnitude(event.eqMessage.magnitude)) }}</div>
                                        <div v-if="!event.eqMessage.assumptionText && (event.eqMessage.magnitude != null || event.eqMessage.depth != null)" class="depth">{{ event.eqMessage.depthText }}</div>
                                        <div class="type" v-if="settingsStore.advancedSettings.displayApiType">{{ event.eqMessage.source === 'gqEew' ? gqQualityLabels[event.eqMessage.quality] ?? '?' : getProviderLabel(event.eqMessage) }}</div>
                                    </div>
                                </div>
                                <div class="eew-buttons" v-if="event.showMenu">
                                    <el-button class="eew-button" type="primary" plain @click="event.mute = !event.mute">{{ event.mute ? '取消静默' : '静默' }}</el-button>
                                    <el-button class="eew-button" type="danger" plain @click.stop="event.terminate(true)">关闭预警</el-button>
                                </div>
                            </div>
                        </div>
                        <div class="countdown eew realtime" v-if="settingsStore.mainSettings.displayCountdown">
                            <div
                                class="shindo-bar"
                                :class="getCountdownBarClass(event)"
                                :style="getCountdownProgressStyle(event)"
                                @dblclick="cycleCountdownDisplay(event)"
                            >
                                <template v-if="isWaveProgress">
                                    <template v-if="canShowWaveProgress(event)">
                                        <span class="wave-fill p-wave-fill" aria-hidden="true"></span>
                                        <span class="wave-fill s-wave-fill" aria-hidden="true"></span>
                                    </template>
                                    <span class="countdown-text-track">{{ getCountdownText(event) }}</span>
                                    <span
                                        v-if="canShowWaveProgress(event)"
                                        class="countdown-text-track countdown-text-overlay"
                                        aria-hidden="true"
                                    >{{ getCountdownText(event) }}</span>
                                </template>
                                <span v-else class="countdown-text">{{ getCountdownText(event) }}</span>
                            </div>
                            <div class="info" v-if="event.nearestJmaLoc">
                                <div class="intensity" :class="setClassName(event.userShindo, true, event.eqMessage.isCanceled)">
                                    <div class="intensity-title">推定本地震度</div>
                                    <div :class="event.userShindo != '?'?'shindo':'csis'">
                                        {{ event.userShindo }}
                                    </div>
                                </div>
                            </div>
                            <div class="info" v-else>
                                <div class="intensity" :class="setClassName(event.userCsis, false, event.eqMessage.isCanceled)">
                                    <div class="intensity-title">预估本地烈度</div>
                                    <div class="csis" :class="{
                                        'roman': settingsStore.mainSettings.useRomanCsis,
                                        'scale-75': event.userCsis == '8',
                                        'scale-9': event.userCsis == '7' || event.userCsis == '12'
                                    }">
                                        {{ formatCsis(event.userCsis) }}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="event" v-for="(event, index) of currentEqlistInfoItems" :key="index" v-show="menuId != 'eews'" :class="{ 'midOpacity': tempEqlists && tempEqlists != event.eqMessage.source }">
                        <div class="eew">
                            <div class="bar" :class="getBarClass(event)">
                                <div><InfoFilled style="width: 1em; height: 1em; margin-right: 0.25em;" />{{ event.eqMessage.titleText }}</div>
                                <div v-show="displayEqlistList.length > 1">{{ displayEqlistList.findIndex(e => e == event) + 1 }}/{{ displayEqlistList.length }}</div>
                            </div>
                            <div class="info" @click="() => {
                                event.handleClick();
                                infoPageCounter = infoPageCounter - infoPageCounter % 10;
                            }">
                                <div class="background" :class="event.eqMessage.className"></div>
                                <div v-if="event.eqMessage.useShindo" class="intensity" :class="event.eqMessage.className">
                                    <div class="intensity-title">{{ event.eqMessage.intTitle || '最大震度' }}</div>
                                    <div :class="formatShindo(event.eqMessage.maxIntensity) != '?'?'shindo':'csis'">
                                        {{ formatShindo(event.eqMessage.maxIntensity) }}
                                    </div>
                                </div>
                                <div v-else class="intensity" :class="event.eqMessage.className">
                                    <div class="intensity-title">{{ event.eqMessage.intTitle || '预估最大烈度' }}</div>
                                    <div class="csis" :class="{
                                        'roman': settingsStore.mainSettings.useRomanCsis,
                                        'scale-75': event.eqMessage.maxIntensity == '8',
                                        'scale-9': event.eqMessage.maxIntensity == '7' || event.eqMessage.maxIntensity == '12'
                                    }">
                                        {{ formatCsis(event.eqMessage.maxIntensity) }}
                                    </div>
                                </div>
                                <div class="right">
                                    <ScrollingText class="location" :text="event.eqMessage.hypocenter || '震源 調査中'" />
                                    <div class="time">{{ event.eqMessage.originTime + ` (${formatTimeZone(event.eqMessage.timeZone)})` }}</div>
                                    <div class="bottom">
                                        <div class="magnitude">{{ event.eqMessage.magnitude == null ? '規模 調査中' : formatMagnitude(event.eqMessage.magnitude) }}</div>
                                        <div v-if="event.eqMessage.magnitude != null || event.eqMessage.depth != null" class="depth">{{ event.eqMessage.depthText }}</div>
                                        <div class="type" v-if="settingsStore.advancedSettings.displayApiType">{{ getProviderLabel(event.eqMessage) }}</div>
                                    </div>
                                </div>
                                <div class="eew-buttons" v-if="event.showMenu">
                                    <el-button 
                                    class="eew-button" 
                                    type="danger" 
                                    plain 
                                    :disabled="!event.isActive"
                                    @click.stop="() => {
                                        if(tempEqlists == event.eqMessage.source) {
                                            tempEqlists = ''
                                        }
                                        event.deactivate()
                                    }"
                                    >关闭信息</el-button>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="event" v-if="settingsStore.isDataSourceEnabled('nmefcTsunami') && statusStore.isActive.nmefcTsunami">
                        <div class="eew" v-show="menuId != 'eews'" :class="{ 'midOpacity': tempEqlists && tempEqlists != 'nmefcTsunami' }">
                            <div class="bar" :class="statusStore.tsunamiMessage.nmefcTsunami.className">
                                <div><WarnTriangleFilled style="width: 1em; height: 1em; margin-right: 0.25em;" />{{ statusStore.tsunamiMessage.nmefcTsunami.titleText }}</div>
                            </div>
                            <div class="tsunami-info" :class="{ 'four-legends': statusStore.tsunamiMessage.nmefcTsunami.status >= 4 }" v-if="cnTsunamiBaseMap">
                                <div class="background" :class="statusStore.tsunamiMessage.nmefcTsunami.className"></div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 4" class="legend tsunami-purple"></div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 4" class="text">大海啸警报</div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 3" class="legend tsunami-red"></div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 3" class="text">海啸警报</div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 2" class="legend tsunami-yellow"></div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 2" class="text">海啸注意报</div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 1" class="legend tsunami-blue"></div>
                                <div v-show="statusStore.tsunamiMessage.nmefcTsunami.status >= 1" class="text">轻微海面变动</div>
                            </div>
                            <div class="tsunami-info" v-else>
                                <div class="background" :class="statusStore.tsunamiMessage.nmefcTsunami.className"></div>
                                <div class="text" style="justify-self: end; text-align: right;">无地图显示</div>
                                <div class="text">请查看侧栏信息</div>
                            </div>
                        </div>
                    </div>
                    <div class="event" v-if="settingsStore.isDataSourceEnabled('jmaTsunami') && statusStore.isActive.jmaTsunami">
                        <div class="eew" v-show="menuId != 'eews'" :class="{ 'midOpacity': tempEqlists && tempEqlists != 'jmaTsunami' }">
                            <div class="bar" :class="statusStore.tsunamiMessage.jmaTsunami.className">
                                <div><WarnTriangleFilled style="width: 1em; height: 1em; margin-right: 0.25em;" />{{ statusStore.tsunamiMessage.jmaTsunami.titleText }}</div>
                            </div>
                            <div class="tsunami-info" :class="{ 'four-legends': statusStore.tsunamiMessage.jmaTsunami.status >= 4 }">
                                <div class="background" :class="statusStore.tsunamiMessage.jmaTsunami.className"></div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 4" class="legend tsunami-purple"></div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 4" class="text">大津波警報</div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 3" class="legend tsunami-red"></div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 3" class="text">津波警報</div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 2" class="legend tsunami-yellow"></div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 2" class="text">津波注意報</div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 1" class="legend tsunami-blue"></div>
                                <div v-show="statusStore.tsunamiMessage.jmaTsunami.status >= 1" class="text">若干の海面変動</div>
                            </div>
                        </div>
                    </div>
                    <div class="event">
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayMaxInt && settingsStore.mainSettings.displaySeisNet.palertNet && settingsStore.mainSettings.displaySeisNet.displayPalertShindo && statusStore.isTauri">
                            <div class="shindo-bar gray">P-Alert实时</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(palertMaxShindo, true)">
                                    <div class="intensity-title">最大震度</div>
                                    <div :class="palertMaxShindo != '?'?'shindo':'csis'">
                                        {{ palertMaxShindo }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayPeriodMaxInt && settingsStore.mainSettings.displaySeisNet.palertNet && settingsStore.mainSettings.displaySeisNet.displayPalertShindo && palertPeriodMaxShindo != '?' && statusStore.isTauri">
                            <div class="shindo-bar" :class="palertPeriodBarClass">P-Alert区间</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(palertPeriodMaxShindo, true)">
                                    <div class="intensity-title">最大震度</div>
                                    <div :class="palertPeriodMaxShindo != '?'?'shindo':'csis'">
                                        {{ palertPeriodMaxShindo }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayMaxInt && settingsStore.mainSettings.displaySeisNet.tremNet && settingsStore.mainSettings.displaySeisNet.displayTremShindo">
                            <div class="shindo-bar gray">TREM实时</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(tremMaxShindo, true)">
                                    <div class="intensity-title">最大震度</div>
                                    <div :class="tremMaxShindo != '?'?'shindo':'csis'">
                                        {{ tremMaxShindo }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayPeriodMaxInt && settingsStore.mainSettings.displaySeisNet.tremNet && settingsStore.mainSettings.displaySeisNet.displayTremShindo && tremPeriodMaxShindo != '?'">
                            <div class="shindo-bar" :class="tremPeriodBarClass">TREM区间</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(tremPeriodMaxShindo, true)">
                                    <div class="intensity-title">最大震度</div>
                                    <div :class="tremPeriodMaxShindo != '?'?'shindo':'csis'">
                                        {{ tremPeriodMaxShindo }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayMaxInt && settingsStore.mainSettings.displaySeisNet.niedNet && settingsStore.mainSettings.displaySeisNet.displayNiedShindo">
                            <div class="shindo-bar gray">NIED实时</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(niedMaxShindo, true)">
                                    <div class="intensity-title">最大震度</div>
                                    <div :class="niedMaxShindo != '?'?'shindo':'csis'">
                                        {{ niedMaxShindo }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayPeriodMaxInt && settingsStore.mainSettings.displaySeisNet.niedNet && settingsStore.mainSettings.displaySeisNet.displayNiedShindo && niedPeriodMaxShindo != '?'">
                            <div class="shindo-bar" :class="niedPeriodBarClass">NIED区间</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(niedPeriodMaxShindo, true)">
                                    <div class="intensity-title">最大震度</div>
                                    <div :class="niedPeriodMaxShindo != '?'?'shindo':'csis'">
                                        {{ niedPeriodMaxShindo }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayMaxInt && settingsStore.mainSettings.displaySeisNet.kmaNet && settingsStore.mainSettings.displaySeisNet.displayKmaInt">
                            <div class="shindo-bar gray">PEWS实时</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(kmaMaxInt, false)">
                                    <div class="intensity-title">最大烈度</div>
                                    <div class="csis" :class="{
                                        'roman': settingsStore.mainSettings.useRomanCsis,
                                        'scale-75': kmaMaxInt == '8',
                                        'scale-9': kmaMaxInt == '7' || kmaMaxInt == '12'
                                    }">
                                        {{ formatCsis(kmaMaxInt) }}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="eew realtime" v-if="settingsStore.mainSettings.displaySeisNet.displayPeriodMaxInt && settingsStore.mainSettings.displaySeisNet.kmaNet && settingsStore.mainSettings.displaySeisNet.displayKmaInt && kmaPeriodMaxInt != '?'">
                            <div class="shindo-bar" :class="kmaPeriodBarClass">PEWS区间</div>
                            <div class="info">
                                <div class="intensity" :class="setClassName(kmaPeriodMaxInt, false)">
                                    <div class="intensity-title">最大烈度</div>
                                    <div class="csis" :class="{
                                        'roman': settingsStore.mainSettings.useRomanCsis,
                                        'scale-75': kmaPeriodMaxInt == '8',
                                        'scale-9': kmaPeriodMaxInt == '7' || kmaPeriodMaxInt == '12'
                                    }">
                                        {{ formatCsis(kmaPeriodMaxInt) }}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="left-bottom">
                    <div class="legend" v-if="settingsStore.mainSettings.displayLegend && !settingsStore.mainSettings.disableEewBaseMap && (activeEewList.length > 0 || menuId == 'eqlists')">
                        <div class="single-legend" v-for="(className, index) of classNameArray" :key="index">
                            <div class="align-right">{{ settingsStore.mainSettings.useRomanCsis ? csisRomanArray[index] : csisArray[index] }}</div>
                            <div class="color" :class="className"></div>
                            <div class="align-left">{{ shindoArray[index] }}</div>
                        </div>
                        <div class="sub-title single-legend">
                            <div class="align-right">烈度</div>
                            <div class="color"></div>
                            <div class="align-left">震度</div>
                        </div>
                        <div class="legend-title">地图颜色</div>
                    </div>
                    <div class="ws-status">
                        <div>WebSocket状态: </div>
                        <div v-if="statusStore.activeWolfxSources.length > 0" :class="'s' + webSocketStatus.wolfx.readyState">Wolfx{{ webSocketStatus.wolfx.urlIndex ? '(B)' : '' }}</div>
                        <div v-if="statusStore.activeLipoSources.length > 0" :class="lipoStatusClass">Lipo</div>
                        <div v-if="statusStore.activeP2pquakeSources.length > 0" :class="'s' + webSocketStatus.p2pquake.readyState">P2PQ{{ webSocketStatus.p2pquake.urlIndex ? '(B)' : '' }}</div>
                        <div v-if="accessStore.canUse('gqEew') && statusStore.isApiEnabled('gqEew', 'globalquake')" :class="'s' + webSocketStatus.gq.readyState">GQ{{ webSocketStatus.gq.urlIndex ? '(B)' : '' }}</div>
                    </div>
                    <div class="update-time" v-if="settingsStore.mainSettings.displayPageRunningTime">
                        运行时间: {{ pageRunningTimeText }}
                    </div>
                    <div class="update-time" v-if="settingsStore.mainSettings.displayClock" @dblclick="resetSeisNetDelay">
                        当前时间: {{ currentTimeText }} (UTC{{ formatTimeZone(systemTimeZone) }})
                    </div>
                    <div class="update-time" :class="statusStore.seisNetReplayDelay > 0 ? 'replay' : isPalertDelayed ? 'delayed' : ''" v-if="settingsStore.mainSettings.displaySeisNet.palertNet && statusStore.isTauri" @dblclick="resetSeisNetDelay">
                        P-Alert: {{ palertUpdateTime }} (UTC+8)
                    </div>
                    <div class="update-time" :class="statusStore.seisNetReplayDelay > 0 ? 'replay' : isTremDelayed ? 'delayed' : ''" v-if="settingsStore.mainSettings.displaySeisNet.tremNet" @dblclick="resetSeisNetDelay">
                        TREM-Net : {{ tremUpdateTime }} (UTC+8)
                    </div>
                    <div class="update-time" :class="statusStore.seisNetReplayDelay > 0 ? 'replay' : isNiedDelayed ? 'delayed' : ''" v-if="settingsStore.mainSettings.displaySeisNet.niedNet" @dblclick="resetSeisNetDelay">
                        強震モニタ: {{ niedUpdateTime }} (UTC+9)
                    </div>
                    <div class="update-time" :class="isKmaDelayed ? 'delayed' : ''" v-if="settingsStore.mainSettings.displaySeisNet.kmaNet" @dblclick="resetSeisNetDelay">
                        KMA-PEWS: {{ kmaUpdateTime }} (UTC+9)
                    </div>
                </div>
                <div
                    v-if="settingsStore.mainSettings.displayAreaIntensities ||
                        (settingsStore.mainSettings.displaySeisNet.niedHypoInfShowTimeDistanceGraph &&
                        statusStore.inferredHypocenterResults.nied.length)"
                    class="bottom-right-panels"
                >
                    <div
                        v-if="settingsStore.mainSettings.displaySeisNet.niedHypoInfShowTimeDistanceGraph &&
                            statusStore.inferredHypocenterResults.nied.length"
                        class="hypocenter-graphs"
                    >
                        <HypocenterTimeDistanceGraph
                            v-for="(result, index) in statusStore.inferredHypocenterResults.nied"
                            :key="`${result.clusterId ?? index}-${result.updates ?? 0}`"
                            :result="result"
                            source="nied"
                        />
                    </div>
                    <div class="int-list" v-if="settingsStore.mainSettings.displayAreaIntensities">
                        <div class="csis-list" v-show="displayIntensityLists.csisList.length">
                            <div class="row" v-for="(item, index) of displayIntensityLists.csisList" :key="index">
                                <ScrollingText class="name" :text="item.name" />
                                <div class="int" :class="setClassName(item.intensity, false)">
                                    <div class="csis" :class="{
                                        'roman': settingsStore.mainSettings.useRomanCsis,
                                        'scale-9': item.intensity == '8'
                                    }">{{ formatCsis(item.intensity) }}</div>
                                </div>
                            </div>
                        </div>
                        <div class="shindo-list" v-show="displayIntensityLists.shindoList.length">
                            <div class="row" v-for="(item, index) of displayIntensityLists.shindoList" :key="index">
                                <ScrollingText class="name" :text="item.name" />
                                <div class="int" :class="setClassName(item.intensity, true)">
                                    <div class="shindo">{{ item.intensity }}</div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="bottom-right">
                    <div class="mocking" v-if="statusStore.isActive.mockEew" :class="blinkStatus ? 'mock-1' : 'mock-0'">模拟预警中</div>
                    <el-button
                    class="home"
                    :icon="HomeFilled"
                    v-show="!isAutoZoom"
                    @click="handleHome"></el-button>
                </div>
                <el-menu
                class="menu"
                :default-active="menuId"
                :collapse="true"
                @select="handleMenu">
                    <el-menu-item index="main">
                        <el-icon>
                            <FullScreen />
                        </el-icon>
                    </el-menu-item>
                    <el-menu-item index="eews">
                        <el-icon>
                            <WarnTriangleFilled />
                        </el-icon>
                    </el-menu-item>
                    <el-menu-item index="eqlists">
                        <el-icon>
                            <InfoFilled />
                        </el-icon>
                    </el-menu-item>
                    <el-menu-item index="settings">
                        <el-icon>
                            <Setting />
                        </el-icon>
                    </el-menu-item>
                </el-menu>
            </div>
            <div class="drawer" ref="drawer" :inert="!isDrawerOpen" :aria-hidden="!isDrawerOpen">
                <EqlistComponent v-show="drawerMenuId == 'eqlists'" />
                <SettingsComponent v-show="drawerMenuId == 'settings'" />
            </div>
            <transition name="dialog-fade">
                <div class="statusContainer" v-show="statusStore.showStatusPanel">
                    <StatusComponent />
                </div>
            </transition>
        </div>
    </div>
</template>

<script setup>
import { formatMagnitude } from '@/utils/EarthquakeParameters';
import L from 'leaflet';
import 'leaflet.vectorgrid';
import 'leaflet/dist/leaflet.css';
import '@/assets/background.css';
import { ref, reactive, toRaw, computed, nextTick, onMounted, onBeforeUnmount, onUnmounted, watch, watchEffect, provide } from 'vue';
import { HomeFilled, FullScreen, WarnTriangleFilled, InfoFilled, Setting } from '@element-plus/icons-vue';
import { eewSources, eqlistSources, seisNetSources, getProviderLabel, tsunamiSources, useStatusStore } from '@/stores/status';
import { useSettingsStore } from '@/stores/settings';
import { useAccessStore } from '@/stores/access';
import { useTimeStore } from '@/stores/time';
import { getGridNetworkRelation, shouldDisplayNetworkGrid, shouldIncludeEewSWaveBounds } from '@/features/eew/EewNetworkRelations';
import { getLayerViewTarget, collectFilledAreaBounds, collectStrokedAreaBounds, isInEqlistFocusRegion } from '@/features/map/MapViewBounds';
import { initMapZoom, destroyMapZoom, isMapZooming, requestMapDraw, cancelMapDraw } from '@/features/map/MapZoomController';
import EqlistComponent from './EqlistComponent.vue';
import SettingsComponent from './SettingsComponent.vue';
import ScrollingText from './components/ScrollingText.vue';
import { calcPassedTime, setClassName, getShindoRank, classNameArray, pointDistToCnArea, pointDistToKrArea, csisArray, shindoArray, calcCsisLevel, calcJmaShindoLevel, formatTimeZone, simplifyTopoJson, formatCsis, csisRomanArray, formatShindo, msToTime, stampToTime, systemTimeZone } from '@/utils/Utils';
import { topojsonUrls } from '@/utils/Urls';
import { jmaSeisIntLoc } from '@/utils/JmaSeisIntLoc';
import { jmaAreaOrder } from '@/utils/JmaAreaOrder';
import { mergeJmaHistoryAreas } from '@/features/history/JmaEarthquakeDetail';
import { selectIntensityDisplayLists } from '@/features/map/IntensityList';
import { isTauri } from '@tauri-apps/api/core';
import { storeToRefs } from 'pinia';
import { simpleIcon } from '@/classes/StationClasses';
import { feature } from 'topojson-client';
import { cnCityLabels, cnProvinceLabels, jpPrefLabels } from '@/utils/Labels';
import terminator from '@joergdietrich/leaflet.terminator';
import StatusComponent from './StatusComponent.vue';
import HypocenterTimeDistanceGraph from './components/HypocenterTimeDistanceGraph.vue';

const gqQualityLabels = ['S', 'A', 'B', 'C', 'D', 'E', 'F']
const style = window.getComputedStyle(document.body)
const classNameColors = {}, tsunamiColors = {}
classNameArray.forEach(color => classNameColors[color] = style.getPropertyValue(`--${color}`).trim())
classNameArray.forEach(color => tsunamiColors[color] = style.getPropertyValue(`--tsunami-${color}`).trim())
const statusStore = useStatusStore()
const settingsStore = useSettingsStore()
const accessStore = useAccessStore()
const timeStore = useTimeStore()
const currentTimeText = computed(() => stampToTime(timeStore.currentTimeStamp, systemTimeZone))
const pageRunningTimeText = computed(() => msToTime(timeStore.pageRunningTime))
let map, jpEewBaseMap, krEewBaseMap, cnEewBaseMap, jpTsunamiBaseMap, cnTsunamiBaseMap, labelLayer1, labelLayer2, terminatorLayer, terminatorFillLayer, cnFaultBaseMap
let eewBaseGroup, tsunamiBaseGroup
let userPane, eewMarkerPane, eqlistMarkerPane, eewReachPane, historyMarkerPane, wavePane, waveFillPane, taiwanGridPane, niedGridPane, kmaGridPane, eewBasePane, tsunamiBasePane, labelPane1, labelPane2
let userMarker
const defaultLatLng = [38.1, 104.6]
const { isValidUserLatLng, isValidViewLatLng, isDisplayUser, nearestJmaLoc } = storeToRefs(settingsStore)
const userLatLng = computed(() => settingsStore.mainSettings.userLatLng)
const viewLatLng = computed(() => settingsStore.mainSettings.viewLatLng)
const zoomLevel = ref(settingsStore.mainSettings.defaultZoom)
const resetSeisNetDelay = () => statusStore.seisNetReplayDelay = 0
const tempEqlists = ref('')
let tempEqlistsTimer
const handleTempEqlists = (time, source = '') => {
    clearTimeout(tempEqlistsTimer)
    if(time && source) {
        clearHistoryList()
        tempEqlists.value = source
        tempEqlistsTimer = setTimeout(() => {
            tempEqlists.value = ''
            setView()
        }, time);
    }
    else {
        tempEqlists.value = ''
    }
}
provide('handleTempEqlists', handleTempEqlists)
const defaultMenuId = computed(() => {
    let defaultMenuId = 'main'
    if(tempEqlists.value) {
        defaultMenuId = 'eqlists'
    }
    else {
        const isActive = statusStore.isActive
        const isEewOrNetActive = [...eewSources, ...seisNetSources, 'mockEew'].some(key => isActive[key])
        const isEqlistOrTsunamiActive = [...eqlistSources, ...tsunamiSources].some(key => isActive[key])
        if(isEewOrNetActive && isEqlistOrTsunamiActive) {
            defaultMenuId = 'main'
        }
        else if(isEewOrNetActive) {
            defaultMenuId = 'eews'
        }
        else if(isEqlistOrTsunamiActive && !settingsStore.mainSettings.disableLastingEqlists) {
            defaultMenuId = 'eqlists'
        }
        else {
            defaultMenuId = settingsStore.mainSettings.defaultMenuId
        }
    }
    return defaultMenuId
})
const menuId = ref(defaultMenuId.value)
provide('menuId', menuId)
const drawerWidth = 400
const isDrawerOpen = computed(() => menuId.value == 'settings' ||
    menuId.value == 'eqlists' && !settingsStore.mainSettings.hideDrawer)
const drawerMenuId = ref('eqlists')
watch([isDrawerOpen, menuId], ([open, menu]) => {
    // Keep the outgoing panel's contents in place until it has slid off screen.
    if(open) drawerMenuId.value = menu
}, { immediate: true })
let autoZoomTimer
let firstMsg = false
const blinkStatus = ref(false)
let tsunamiFlickerCounter = 0
const infoPageCounter = ref(0)
const eventsPerPage = computed(() => (menuId.value == 'main' || menuId.value == 'settings') && (activeEewList.length > 0 && displayEqlistList.value.length > 0) ? 1 : 2)
const eewInfoTotalPages = computed(() => Math.ceil(activeEewList.length / eventsPerPage.value))
const currentEewInfoPage = computed(() => Math.floor(infoPageCounter.value / 10) % eewInfoTotalPages.value)
const currentEewInfoItems = computed(() => activeEewList.slice(eventsPerPage.value * currentEewInfoPage.value, eventsPerPage.value * (currentEewInfoPage.value + 1)))
const eqlistInfoTotalPages = computed(() => Math.ceil(displayEqlistList.value.length / eventsPerPage.value))
const tempEqlistInfoPage = computed(() => {
    if(!tempEqlists.value) return null
    const index = displayEqlistList.value.findIndex(event => event.eqMessage.source == tempEqlists.value)
    return index < 0 ? null : Math.floor(index / eventsPerPage.value)
})
const currentEqlistInfoPage = computed(() => tempEqlistInfoPage.value ?? Math.floor(infoPageCounter.value / 10) % eqlistInfoTotalPages.value)
const currentEqlistInfoItems = computed(() => displayEqlistList.value.slice(eventsPerPage.value * currentEqlistInfoPage.value, eventsPerPage.value * (currentEqlistInfoPage.value + 1)))
const handleManual = ()=>{
    isAutoZoom.value = false
    clearPendingFocus()
    clearViewTarget()
    clearTimeout(autoZoomTimer)
    autoZoomTimer = setTimeout(() => {
        handleHome()
    }, 60 * 1000);
}
const handleHome = ()=>{
    isAutoZoom.value = true
    setView(true)
}
const handleMenu = (index)=>{
    const shouldHandleHome = menuId.value == index
    if(shouldHandleHome && index == 'eqlists' && isAutoZoom.value) settingsStore.mainSettings.hideDrawer = !settingsStore.mainSettings.hideDrawer
    menuId.value = index
    if(shouldHandleHome || isAutoZoom.value) handleHome()
}
provide('handleHome', handleHome)
const drawer = ref(null)
const webSocketStatus = computed(() => statusStore.webSocketStatus)
const lipoStatusClass = computed(() => webSocketStatus.value.lipo.readyState == 1 && statusStore.lipoAuthStatus != 1
    ? 'incomplete'
    : `s${webSocketStatus.value.lipo.readyState}`
)
const palertUpdateTime = ref('1970-01-01 08:00:00')
const palertMaxShindo = ref('?')
const palertPeriodMaxShindo = ref('?')
const palertPeriodBarClass = ref('gray')
const isPalertDelayed = ref(true)
provide('palertUpdateTime', palertUpdateTime)
provide('palertMaxShindo', palertMaxShindo)
provide('palertPeriodMaxShindo', palertPeriodMaxShindo)
provide('palertPeriodBarClass', palertPeriodBarClass)
const tremUpdateTime = ref('1970-01-01 08:00:00')
const tremMaxShindo = ref('?')
const tremPeriodMaxShindo = ref('?')
const tremPeriodBarClass = ref('gray')
const isTremDelayed = ref(true)
provide('tremUpdateTime', tremUpdateTime)
provide('tremMaxShindo', tremMaxShindo)
provide('tremPeriodMaxShindo', tremPeriodMaxShindo)
provide('tremPeriodBarClass', tremPeriodBarClass)
const niedUpdateTime = ref('1970-01-01 09:00:00')
const niedMaxShindo = ref('?')
const niedPeriodMaxShindo = ref('?')
const niedPeriodBarClass = ref('gray')
const isNiedDelayed = ref(true)
provide('niedUpdateTime', niedUpdateTime)
provide('niedMaxShindo', niedMaxShindo)
provide('niedPeriodMaxShindo', niedPeriodMaxShindo)
provide('niedPeriodBarClass', niedPeriodBarClass)
const kmaUpdateTime = ref('1970-01-01 09:00:00')
const kmaMaxInt = ref('?')
const kmaPeriodMaxInt = ref('?')
const kmaPeriodBarClass = ref('gray')
const isKmaDelayed = ref(true)
provide('kmaUpdateTime', kmaUpdateTime)
provide('kmaMaxInt', kmaMaxInt)
provide('kmaPeriodMaxInt', kmaPeriodMaxInt)
provide('kmaPeriodBarClass', kmaPeriodBarClass)
const isAutoZoom = ref(true)
const activeEewList = reactive([])
const eqlistList = reactive([])
const historyList = reactive([])
statusStore.historyList = historyList
const activeEqlistList = computed(() => eqlistList.filter(event => event.isActive))
const displayEqlistList = computed(() => historyList.length > 0 ? historyList : eqlistList.filter(event => settingsStore.mainSettings.alwaysDisplayLatestInfo ? event.isActive || event.isLatest : event.isActive))
provide('activeEewList', activeEewList)
provide('eqlistList', eqlistList)
provide('historyList', historyList)
const clearHistoryList = () => {
    while(historyList.length > 0) historyList[0].deactivate()
}
watch(() => settingsStore.mainSettings.displayHistoryStations, enabled => {
    for(const event of historyList) {
        if(!enabled) event.terminateStations()
        else if(event.eqMessage.jmaEventId) event.createJmaStations()
        else if(event.eqMessage.intReportId) statusStore.getIrDetail(event.eqMessage.intReportId)
    }
    if(historyList.length > 0) setView()
})
watch([
    () => `${activeEewList.length}|${displayEqlistList.value.length}|${menuId.value}`,
    tempEqlistInfoPage,
], ([layout, tempPage], [previousLayout]) => {
    if(tempPage !== null) infoPageCounter.value = tempPage * 10
    else if(layout !== previousLayout) infoPageCounter.value = 0
})
const jmaTsunamiWarnArea = computed(() => {
    if (!statusStore.isActive.jmaTsunami) return {}
    const warnArea = JSON.parse(statusStore.tsunamiMessage.jmaTsunami.warnArea)
    const jmaTsunamiWarnArea = {}
    warnArea.forEach(item => {
        if (item.level > 0) jmaTsunamiWarnArea[item.code] = item
    })
    return jmaTsunamiWarnArea
})
const nmefcTsunamiWarnArea = computed(() => {
    if (!statusStore.isActive.nmefcTsunami) return {}
    const warnArea = JSON.parse(statusStore.tsunamiMessage.nmefcTsunami.warnArea)
    const nmefcTsunamiWarnArea = {}
    warnArea.forEach(item => {
        nmefcTsunamiWarnArea[item.name] = item
    })
    return nmefcTsunamiWarnArea
})
const activeSources = computed(() =>
    new Set([...activeEewList.map(event => event.eqMessage.source), ...activeEqlistList.value.map(event => event.eqMessage.source)])
)
watch(activeSources, newVal => {
    [...eewSources, ...eqlistSources, 'mockEew'].forEach(source => {
        statusStore.isActive[source] = newVal.has(source)
    })
})
const isWaveProgress = computed(() => settingsStore.mainSettings.countdownBarStyle == 'wave-progress')
const canShowWaveProgress = event => event.countdown >= 0 && !event.eqMessage.isCanceled
const getCountdownText = event => {
    if(event.countdownDisplayMode == 'distance') {
        const distance = event.userDist
        return Number.isFinite(distance) && distance >= 0 ? `${distance.toFixed(distance < 1000 ? 1 : 0)} km` : '- km'
    }
    const countdown = !isWaveProgress.value && event.countdownDisplayMode == 'p' ? event.pCountdown : event.countdown
    if(countdown == 0) return '已抵达'
    const text = event.countdown == -1 ? '-' : Math.ceil(countdown)
    return `${text}秒`
}
const getCountdownBarClass = event => {
    const unavailable = event.countdown < 0 || event.eqMessage.isCanceled
    if(isWaveProgress.value) return unavailable ? 'gray' : 'wave-progress'
    if(event.countdownDisplayMode == 'p') return 'blue'
    if(unavailable) return 'gray'
    if(event.countdown <= 15) return 'red'
    if(event.countdown <= 60) return 'orange'
    return 'yellow'
}
const cycleCountdownDisplay = event => {
    const modes = isWaveProgress.value ? ['s', 'distance'] : ['s', 'p', 'distance']
    const currentMode = isWaveProgress.value && event.countdownDisplayMode == 'p' ? 's' : event.countdownDisplayMode
    event.countdownDisplayMode = modes[(modes.indexOf(currentMode) + 1) % modes.length]
}
const getWaveProgress = (reachTime, countdown) => {
    if(!Number.isFinite(reachTime) || reachTime < 0 || !Number.isFinite(countdown) || countdown < 0) return 0
    if(reachTime === 0) return countdown === 0 ? 100 : 0
    // The existing countdown uses the event's origin time and calibrated clock.
    return Math.min(Math.max(1 - countdown / reachTime, 0), 1) * 100
}
const getCountdownProgressStyle = event => {
    if(!isWaveProgress.value) return null
    return {
        '--p-progress': (event.eqMessage.isCanceled ? 0 : getWaveProgress(event.pReachTime, event.pCountdown)) + '%',
        '--s-progress': (event.eqMessage.isCanceled ? 0 : getWaveProgress(event.sReachTime, event.countdown)) + '%',
    }
}
const getBarClass = (event)=>{
    const eqMessage = event.eqMessage
    if(eqMessage.isEew){
        if(eqMessage.isCanceled) return 'dark-gray'
        else if(eqMessage.isWarn) return 'red'
        else return 'orange'
    }
    else {
        if(event.isActive) return 'gray'
        else return 'dark-gray'
    }
}
let mainInterval, terminatorInterval, terminatorUpdateTimer
let mapLoadMessageTimer, mapLoadRetryTimer
let isDisposed = false
const mapLoadWatchStops = new Set()
const trackMapLoadWatch = stop => mapLoadWatchStops.add(stop)
const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && pendingMapUpdate) {
        requestMapUpdate()
    }
}
onMounted(()=>{
    map = L.map('mainMap', {
        attributionControl: false,
        center: defaultLatLng,
        zoom: 4,
        minZoom: 2,
        maxZoom: 12,
        worldCopyJump: true
    })
    //傻逼Leaflet
    L.Marker.prototype._animateZoom = function (opt) {
        if (!this._map) {
            return;
        }
        const pos = this._map._latLngToNewLayerPoint(this._latlng, opt.zoom, opt.center).round();
        this._setPos(pos);
    }
    L.Tooltip.prototype._animateZoom = function (e) {
        if (!this._map) {
            return;
        }
        const pos = this._map._latLngToNewLayerPoint(this._latlng, e.zoom, e.center).round();
        this._setPosition(pos);
    }
    L.Tooltip.prototype._updatePosition = function () {
        if (!this._map) {
            return;
        }
        const pos = this._map.latLngToLayerPoint(this._latlng);
        this._setPosition(pos);
    }
    initMapZoom(map, () => {
        if(pendingMapUpdate) requestMapUpdate()
    })
    statusStore.map = map
    eewBaseGroup = L.layerGroup().addTo(map)
    tsunamiBaseGroup = L.layerGroup().addTo(map)
    map.removeControl(map.zoomControl)
    map.createPane('basePane')
    map.getPane('basePane').style.zIndex = 0
    map.createPane('terminatorFillPane')
    map.getPane('terminatorFillPane').style.zIndex = 9
    map.createPane('waveFillPane')
    waveFillPane = map.getPane('waveFillPane')
    waveFillPane.style.zIndex = 10
    map.createPane('eewBasePane')
    eewBasePane = map.getPane('eewBasePane')
    eewBasePane.style.zIndex = 20
    map.createPane('faultBasePane')
    map.getPane('faultBasePane').style.zIndex = 30
    map.createPane('tsunamiBasePane')
    tsunamiBasePane = map.getPane('tsunamiBasePane')
    tsunamiBasePane.style.zIndex = 40
    map.createPane('taiwanStationPane')
    map.getPane('taiwanStationPane').style.zIndex = 50
    for(let i = -1; i <= 20; i++){
        map.createPane(`palertStationPane${i}`)
        map.getPane(`palertStationPane${i}`).style.zIndex = i + 50
        map.createPane(`tremStationPane${i}`)
        map.getPane(`tremStationPane${i}`).style.zIndex = i + 50
        map.createPane(`niedStationPane${i}`)
        map.getPane(`niedStationPane${i}`).style.zIndex = i + 50
    }
    for(let i = -1; i <= 13; i++){
        map.createPane(`kmaStationPane${i}`)
        map.getPane(`kmaStationPane${i}`).style.zIndex = i + 50
    }
    for(let i = 0; i <= 12; i++){
        map.createPane(`intReportStationPane${i}`)
        map.getPane(`intReportStationPane${i}`).style.zIndex = i + 75
    }
    map.createPane('userPane')
    userPane = map.getPane('userPane')
    userPane.style.zIndex = 100
    map.createPane('terminatorPane')
    map.getPane('terminatorPane').style.zIndex = 130
    map.createPane('taiwanGridPane')
    taiwanGridPane = map.getPane('taiwanGridPane')
    taiwanGridPane.style.zIndex = 140
    map.createPane('niedGridPane')
    niedGridPane = map.getPane('niedGridPane')
    niedGridPane.style.zIndex = 140
    map.createPane('kmaGridPane')
    kmaGridPane = map.getPane('kmaGridPane')
    kmaGridPane.style.zIndex = 140
    map.createPane('wavePane')
    wavePane = map.getPane('wavePane')
    wavePane.style.zIndex = 150
    map.createPane('labelPane1')
    labelPane1 = map.getPane('labelPane1')
    labelPane1.style.zIndex = 190
    map.createPane('labelPane2')
    labelPane2 = map.getPane('labelPane2')
    labelPane2.style.zIndex = 190
    map.createPane('eqlistMarkerPane')
    eqlistMarkerPane = map.getPane('eqlistMarkerPane')
    eqlistMarkerPane.style.zIndex = 197
    map.createPane('historyMarkerPane')
    historyMarkerPane = map.getPane('historyMarkerPane')
    historyMarkerPane.style.zIndex = 198
    map.createPane('eewReachPane')
    eewReachPane = map.getPane('eewReachPane')
    eewReachPane.style.zIndex = 199
    map.createPane('eewMarkerPane')
    eewMarkerPane = map.getPane('eewMarkerPane')
    eewMarkerPane.style.zIndex = 200
    map.createPane('typhoonWindCirclePane')
    map.getPane('typhoonWindCirclePane').style.zIndex = 201
    map.createPane('typhoonPathLinePane')
    map.getPane('typhoonPathLinePane').style.zIndex = 202
    map.createPane('typhoonPointMarkerPane')
    map.getPane('typhoonPointMarkerPane').style.zIndex = 203
    map.createPane('typhoonIconMarkerPane')
    map.getPane('typhoonIconMarkerPane').style.zIndex = 204
    map.on('dragstart', handleManual)
    map.on('zoomstart', () => {
        if(map.touchZoom?._zooming) handleManual()
    })
    map.on('zoomend', () => zoomLevel.value = map.getZoom())
    if(settingsStore.advancedSettings.preventFlickerMode){
        map.on('zoomstart', ()=>{setMapHeight('calc(100% - 1px)');})
        map.on('zoomend', ()=>{setMapHeight('100%');})
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    const userMarkerDrawKey = Symbol()
    watchEffect(()=>{
        nearestJmaLoc.value
        if(!isDisplayUser.value) {
            cancelMapDraw(map, userMarkerDrawKey)
            userMarker?.remove()
            userMarker = null
            return
        }
        const latLng = [...userLatLng.value]
        requestMapDraw(map, userMarkerDrawKey, () => {
            userMarker?.remove()
            userMarker = L.circleMarker(latLng, {
                radius: 8,
                fillOpacity: 0.5,
                weight: 2,
                pane: 'userPane',
                interactive: false
            }).addTo(map)
        })
    })
    watchEffect(() => {
        waveFillPane.style.display = settingsStore.mainSettings.fillSWave ? 'block' : 'none'
    })
    watchEffect(() => {
        eqlistMarkerPane.style.display = historyList.length > 0 ? 'none' : 'block'
        historyMarkerPane.style.display = historyList.length > 0 ? 'block' : 'none'
    })
    watchEffect(() => {
        if(activeEqlistList.value.length > 0) {
            if(tempEqlists.value.endsWith('Eqlist')) {
                eqlistList.forEach(event => {
                    event.hypoMarker?.setOpacity(tempEqlists.value == event.eqMessage.source ? 1 : 0.3)
                })
            }
            else {
                eqlistList.forEach(event => {
                    event.hypoMarker?.setOpacity(event.isActive ? 1 : 0.3)
                })
            }
        }
        else {
            eqlistList.forEach(event => {
                event.hypoMarker?.setOpacity(1)
            })
        }
    })
    labelLayer1 = L.layerGroup().addTo(map);
    labelLayer2 = L.layerGroup().addTo(map);
    loadMaps()
    const terminatorDrawKey = Symbol()
    watch(()=>settingsStore.mainSettings.displayTerminator, newVal => {
        cancelMapDraw(map, terminatorDrawKey)
        terminatorLayer?.remove()
        terminatorFillLayer?.remove()
        terminatorLayer = terminatorFillLayer = null
        clearTimeout(terminatorUpdateTimer)
        clearInterval(terminatorInterval)
        if(!newVal) return
        const update = () => requestMapDraw(map, terminatorDrawKey, () => {
            const time = new Date(timeStore.getTimeStamp())
            if(terminatorLayer) {
                terminatorLayer.setTime(time)
                terminatorFillLayer.setLatLngs(terminatorLayer.getLatLngs())
                return
            }
            terminatorLayer = terminator({
                color: 'black',
                opacity: 0.5,
                weight: 2,
                fill: false,
                pane: 'terminatorPane',
                interactive: false,
                time
            }).addTo(map)
            terminatorFillLayer = L.polygon(terminatorLayer.getLatLngs(), {
                fillColor: 'black',
                fillOpacity: 0.25,
                stroke: false,
                pane: 'terminatorFillPane',
                interactive: false,
            }).addTo(map)
        })
        update()
        terminatorUpdateTimer = setTimeout(update, 6000);
        terminatorInterval = setInterval(update, 30000);
    }, { immediate: true })
    watch([menuId, isDrawerOpen], () => requestMapUpdate({ focus: isAutoZoom.value }))
    watch(defaultMenuId, newVal => {
        if(menuId.value != 'settings' && isAutoZoom.value) {
            menuId.value = newVal
            setView(true)
        }
    }, { immediate: true })
    const activityEvents = ['pointermove', 'pointerdown', 'touchmove', 'wheel', 'keydown', 'input']
    const activityOptions = { capture: true, passive: true }
    watchEffect(onCleanup => {
        if(menuId.value === defaultMenuId.value) return

        let defaultMenuTimer
        let lastReset = -Infinity
        const resetDefaultMenuTimer = () => {
            clearTimeout(defaultMenuTimer)
            defaultMenuTimer = setTimeout(() => {
                menuId.value = defaultMenuId.value
                statusStore.showStatusPanel = false
                requestMapUpdate({ focus: isAutoZoom.value })
            }, 60 * 1000)
        }
        const handleActivity = () => {
            const now = performance.now()
            if(now - lastReset < 100) return
            lastReset = now
            resetDefaultMenuTimer()
        }

        resetDefaultMenuTimer()
        for(const type of activityEvents)
            document.addEventListener(type, handleActivity, activityOptions)
        onCleanup(() => {
            clearTimeout(defaultMenuTimer)
            for(const type of activityEvents)
                document.removeEventListener(type, handleActivity, activityOptions)
        })
    })
    watch(menuId, (newVal) => {
        clearHistoryList()
        simpleIcon.value = newVal == 'eqlists'
        if(isDrawerOpen.value) drawer.value.scrollTop = 0
        if(newVal == 'eews'){
            eqlistMarkerPane.style.opacity = 0.3
            tsunamiBasePane.style.opacity = 0.3 * (tsunamiFlickerCounter ? 1 : 0)
        }
        else{
            eqlistMarkerPane.style.opacity = 1
            tsunamiBasePane.style.opacity = 1 * (tsunamiFlickerCounter ? 1 : 0)
        }
        if(newVal == 'eqlists'){
            eewReachPane.style.opacity = 0.3
            wavePane.style.opacity = 0.3
            waveFillPane.style.opacity = 0.3
        }
        else{
            eewReachPane.style.opacity = 1
            wavePane.style.opacity = 1
            waveFillPane.style.opacity = 1
        }
    }, { immediate: true })
    intervalEvents()
    mainInterval = setInterval(() => {
        intervalEvents()
    }, 500);
    document.addEventListener('keydown', handleKeydown)
})
function handleKeydown(event) {
    const target = event.target
    const tag = target.tagName.toLowerCase()
    const isInput = tag === 'input' || tag === 'textarea' || target.isContentEditable || tag === 'select'
    if (!isInput) {
        switch (event.key) {
            case 'd':
            case 'D':
                settingsStore.mainSettings.hideDrawer = !settingsStore.mainSettings.hideDrawer
                break
            case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight':
                handleManual()
                break
            case 'Tab':
                event.preventDefault()
                const menuArr = ['main', 'eews', 'eqlists']
                const length = menuArr.length
                const currIndex = menuArr.findIndex(id => id == menuId.value) ?? length
                const nextIndex = event.shiftKey ? (currIndex + length - 1) % length : (currIndex + 1) % length
                const nextMenu = menuArr[nextIndex]
                handleMenu(nextMenu)
                break
            case 'a':
            case 'A':
                if(isAutoZoom.value) {
                    handleManual()
                }
                else {
                    handleHome()
                }
                break
            case 'x':
            case 'X':
                statusStore.showStatusPanel = !statusStore.showStatusPanel
                break
            case 'm':
            case 'M':
                if(settingsStore.advancedSettings.mockEew) {
                    statusStore.showMockDialog = !statusStore.showMockDialog
                }
                break
            case 'c':
            case 'C':
                if(menuId.value == 'eqlists') {
                    clearHistoryList()
                }
                break
            case 'f':
            case 'F':
                handleMenu('main')
                break
            case 'e':
            case 'E':
                handleMenu('eews')
                break
            case 'l':
            case 'L':
                handleMenu('eqlists')
                break
            case 's':
            case 'S':
                handleMenu('settings')
                break
            case ',':
            case '<':
                infoPageCounter.value = (infoPageCounter.value - infoPageCounter.value % 10 + 25200 - 10) % 25200
                break
            case '.':
            case '>':
                infoPageCounter.value = (infoPageCounter.value - infoPageCounter.value % 10 + 10) % 25200
                break
        }
    }
}
const renderers = {}
const panes = ['basePane', 'eewBasePane', 'tsunamiBasePane', 'faultBasePane']
const eewBaseMapDefaultFill = '#39393900'
const eewBaseMapDefaultStroke = '#bbbbbb00'
const eewBaseMapActiveStroke = '#bbbbbb'
const tsunamiBaseMapDefaultStroke = '#ffffff00'
settingsStore.mainSettings.useCanvasRenderer && panes.forEach(pane => renderers[pane] = L.canvas({ pane }))
const loadMaps = async (retries = 0) => {
    if(isDisposed) return
    if(!firstMsg){
        clearTimeout(mapLoadMessageTimer)
        mapLoadMessageTimer = setTimeout(() => {
            ElMessage({
                message: '正在加载地图，请稍候…',
                duration: 5000
            })
            firstMsg = true
        }, 1000);
    }
    let resps = []
    try {
        let promises
        if(!isTauri() && ('caches' in window)){
            const cache = await caches.open('topojson')
            promises = Object.keys(topojsonUrls).map(key=>cache.match(topojsonUrls[key]).then(res=>res?.json()))
        }
        else{
            promises = Object.keys(topojsonUrls).map(async key => {
                const res = await fetch(topojsonUrls[key])
                if(!res.ok) throw new Error(`Failed to load map data: ${topojsonUrls[key]} (HTTP ${res.status})`)
                return res.json()
            })
        }
        resps = await Promise.all(promises)
    } catch (err) {
        console.error('Failed to load map data', err)
    }
    if(isDisposed) return
    const [global, cn, cn_eew, cn_fault, jp, jp_eew, jp_tsunami, kr_eew, cn_tsunami] = resps
    const needCnTsunamiMap = settingsStore.isDataSourceEnabled('nmefcTsunami')
        && accessStore.canUse('nmefcTsunamiMap') && 'cn_tsunami' in topojsonUrls
    if(global && cn && cn_eew && cn_fault && jp && jp_eew && kr_eew && jp_tsunami
        && (!needCnTsunamiMap || cn_tsunami)) {
        clearTimeout(mapLoadMessageTimer)
        loadBaseMap(global, 'basePane')
        loadBaseMap(jp, 'basePane')
        loadBaseMap(cn, 'basePane')
        jpEewBaseMap = settingsStore.mainSettings.disableEewBaseMap 
        ? null : loadBaseMap(jp_eew, 'eewBasePane', false, {
            color: eewBaseMapDefaultStroke,
            opacity: 1,
            fillColor: eewBaseMapDefaultFill,
            fillOpacity: 1,
            weight: 1,
        }, eewBaseGroup)
        krEewBaseMap = settingsStore.mainSettings.disableEewBaseMap 
        ? null : loadBaseMap(kr_eew, 'eewBasePane', false, {
            color: eewBaseMapDefaultStroke,
            opacity: 1,
            fillColor: eewBaseMapDefaultFill,
            fillOpacity: 1,
            weight: 1,
        }, eewBaseGroup)
        cnEewBaseMap = settingsStore.mainSettings.disableEewBaseMap 
        ? null : loadBaseMap(cn_eew, 'eewBasePane', false, {
            color: eewBaseMapDefaultStroke,
            opacity: 1,
            fillColor: eewBaseMapDefaultFill,
            fillOpacity: 1,
            weight: 1,
        }, eewBaseGroup)
        trackMapLoadWatch(watch(()=>settingsStore.mainSettings.displayCnFault, newVal => {
            if(cnFaultBaseMap && map.hasLayer(cnFaultBaseMap)) map.removeLayer(cnFaultBaseMap)
            if(newVal) {
                cnFaultBaseMap = loadBaseMap(cn_fault, 'faultBasePane', true, (item) => ({
                    color: (item.properties ?? item).age == 'Qh' ? 'red' : (item.properties ?? item).age == 'Qp3' ? 'orange' : 'green',
                    opacity: 0.5,
                    weight: 1.5,
                }))
            }
        }, { immediate: true }))
        if(settingsStore.mainSettings.displayPlaceName) {
            const createTextIcon = (text, fontSize = 15) => {
                const dpr = 2 * (window.devicePixelRatio || 1);
                const tempCanvas = document.createElement('canvas');
                const tempCtx = tempCanvas.getContext('2d');
                tempCtx.font = `${fontSize}px Arial`;
                const textWidth = tempCtx.measureText(text).width;
                const textHeight = fontSize;

                const canvas = document.createElement('canvas');
                canvas.width = (textWidth + 5) * dpr;
                canvas.height = (textHeight + 5) * dpr;
                const ctx = canvas.getContext('2d');
                ctx.scale(dpr, dpr);
                ctx.font = `${fontSize}px Arial`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = '#ffffffcc';
                ctx.shadowColor = '#000000aa';
                ctx.shadowBlur = 5;
                ctx.fillText(text, canvas.width / dpr / 2, canvas.height / dpr / 2);

                return L.icon({
                    iconUrl: canvas.toDataURL(),
                    iconSize: [canvas.width / dpr, canvas.height / dpr],
                    iconAnchor: [canvas.width / dpr / 2, canvas.height / dpr / 2]
                });
            };
            cnProvinceLabels.forEach(item => {
                const { name, coord } = item
                const label = L.marker(coord, {
                    icon: createTextIcon(name),
                    pane: "labelPane1",
                    interactive: false
                })
                labelLayer1.addLayer(label)
            })
            cnCityLabels.forEach(item => {
                const { name, coord } = item
                const label = L.marker(coord, {
                    icon: createTextIcon(name),
                    pane: "labelPane2",
                    interactive: false
                })
                labelLayer2.addLayer(label)
            })
            jpPrefLabels.forEach(item => {
                const { name, coord } = item
                const label = L.marker(coord, {
                    icon: createTextIcon(name),
                    pane: "labelPane2",
                    interactive: false
                })
                labelLayer2.addLayer(label)
            })
            trackMapLoadWatch(watchEffect(() => {
                labelPane1.style.display = zoomLevel.value >= 5 && zoomLevel.value < 8 ? 'block' : 'none'
                labelPane2.style.display = zoomLevel.value >= 8 ? 'block' : 'none'
            }))
        }
        trackMapLoadWatch(watch(jmaWarnArea, (newVal)=>{
            jpEewBaseMap?.setStyle(feature => {
                const className = (newVal[feature.properties.code] ?? newVal[feature.properties.name])?.className
                return ({
                    color: className ? eewBaseMapActiveStroke : eewBaseMapDefaultStroke,
                    fillColor: classNameColors[className] || eewBaseMapDefaultFill
                })
            })
            if(menuId.value === 'eqlists' && historyList.length > 0) setView()
        }, { deep: true, immediate: true }))
        if(settingsStore.advancedSettings.forceCalcInt){
            trackMapLoadWatch(watch(eewInfoList, newVal=>{
                const newCsisList = {}
                const cnAreaClass = {}, krAreaClass = {}
                cnEewBaseMap?.eachLayer(layer=>{
                    let maxInt = 0
                    newVal.forEach(info=>{
                        const dist = pointDistToCnArea([info.lng, info.lat], layer.feature)
                        const int = Number(calcCsisLevel(info.magnitude, info.calcDepth, dist))
                        if(int > maxInt) maxInt = int
                    })
                    if(maxInt > 0){
                        const className = setClassName(maxInt, false)
                        const layerName = layer.feature.properties.name
                        cnAreaClass[layerName] = className
                        if(!(maxInt in newCsisList)) newCsisList[maxInt] = []
                        newCsisList[maxInt].push(layerName)
                    }
                })
                krEewBaseMap?.eachLayer(layer=>{
                    let maxInt = 0
                    newVal.forEach(info=>{
                        const dist = pointDistToKrArea([info.lng, info.lat], layer.feature)
                        const int = Number(calcCsisLevel(info.magnitude, info.calcDepth, dist))
                        if(int > maxInt) maxInt = int
                    })
                    if(maxInt > 0){
                        const className = setClassName(maxInt, false)
                        const layerName = layer.feature.properties.name
                        krAreaClass[layerName] = className
                        if(!(maxInt in newCsisList)) newCsisList[maxInt] = []
                        newCsisList[maxInt].push(layerName)
                    }
                })
                cnEewBaseMap?.setStyle(feature => {
                    const className = cnAreaClass[feature.properties.name]
                    return ({
                        color: className ? eewBaseMapActiveStroke : eewBaseMapDefaultStroke,
                        fillColor: classNameColors[className] || eewBaseMapDefaultFill
                    })
                })
                krEewBaseMap?.setStyle(feature => {
                    const className = krAreaClass[feature.properties.name]
                    return ({
                        color: className ? eewBaseMapActiveStroke : eewBaseMapDefaultStroke,
                        fillColor: classNameColors[className] || eewBaseMapDefaultFill
                    })
                })
                const newNewCsisList = []
                for(let int = 12; int > 0; int--) {
                    newCsisList[int]?.forEach(name => {
                        newNewCsisList.push({
                            name,
                            intensity: int.toString(),
                            className: setClassName(int, false)
                        })
                    })
                }
                csisList.value = newNewCsisList
            }, { deep: true, immediate: true }))
        }
        if(settingsStore.isDataSourceEnabled('jmaTsunami')) {
            jpTsunamiBaseMap = loadBaseMap(jp_tsunami, 'tsunamiBasePane', false, {
                color: tsunamiBaseMapDefaultStroke,
                opacity: 1,
                weight: map.getZoom(),
            }, tsunamiBaseGroup)
            map.on('zoomend', () => {
                jpTsunamiBaseMap.setStyle({
                    weight: map.getZoom()
                })
            })
            trackMapLoadWatch(watch(jmaTsunamiWarnArea, newVal => {
                jpTsunamiBaseMap.setStyle(feature => ({
                    color: tsunamiColors[newVal[String(feature.properties.code)]?.className] || tsunamiBaseMapDefaultStroke
                }))
                setView()
            }, { deep: true, immediate: true }))
        }
        if(needCnTsunamiMap) {
            cnTsunamiBaseMap = loadBaseMap(cn_tsunami, 'tsunamiBasePane', false, {
                color: tsunamiBaseMapDefaultStroke,
                opacity: 1,
                weight: map.getZoom(),
            }, tsunamiBaseGroup)
            map.on('zoomend', () => {
                cnTsunamiBaseMap.setStyle({
                    weight: map.getZoom()
                })
            })
            trackMapLoadWatch(watch(nmefcTsunamiWarnArea, newVal => {
                cnTsunamiBaseMap.setStyle(feature => ({
                    color: tsunamiColors[newVal[feature.properties.name]?.className] || tsunamiBaseMapDefaultStroke
                }))
                setView()
            }, { deep: true, immediate: true }))
        }
    }
    else {
        if(retries < 50) {
            clearTimeout(mapLoadRetryTimer)
            mapLoadRetryTimer = setTimeout(() => {
                loadMaps(retries + 1)
            }, 2000);
        }
        else {
            ElMessage({
                message: '地图加载失败，请稍后重试！',
                type: 'error',
                duration: 5000
            })
        }
    }
}
watchEffect(() => {
    const blinkOpac = blinkStatus.value ? 1 : 0
    const menuOpac = menuId.value == 'eqlists' ? 0.3 : 1
    // 你不许使用可选链符号（不然报错）
    if(eewMarkerPane) eewMarkerPane.style.opacity = blinkOpac * menuOpac
    if(userPane) userPane.style.opacity = activeEewList.length > 0 ? blinkOpac : 1
    const alwaysDisplayGrid = settingsStore.mainSettings.displaySeisNet.alwaysDisplayGrid
    if(taiwanGridPane) taiwanGridPane.style.opacity = blinkOpac * menuOpac * (shouldDisplayNetworkGrid('taiwanGridPane', statusStore.isActive, alwaysDisplayGrid) ? 1 : 0)
    if(niedGridPane) niedGridPane.style.opacity = blinkOpac * menuOpac * (shouldDisplayNetworkGrid('niedGridPane', statusStore.isActive, alwaysDisplayGrid) ? 1 : 0)
    if(kmaGridPane) kmaGridPane.style.opacity = blinkOpac * menuOpac * (shouldDisplayNetworkGrid('kmaGridPane', statusStore.isActive, alwaysDisplayGrid) ? 1 : 0)
})
const verifyUpToDate = (time, timeZone, interval) => {
    if (!time || !Number.isFinite(timeZone) || !interval) return
    return calcPassedTime(time, timeZone) <= interval
}
const intervalEvents = ()=>{
    blinkStatus.value = !blinkStatus.value
    tsunamiFlickerCounter = (tsunamiFlickerCounter + 1) % 6
    if(!tempEqlists.value) infoPageCounter.value = (infoPageCounter.value + 1) % 25200
    tsunamiBasePane.style.opacity = (tsunamiFlickerCounter ? 1 : 0) * (menuId.value == 'eews' ? 0.3 : 1)
    isPalertDelayed.value = !verifyUpToDate(palertUpdateTime.value, 8, 20000)
    isTremDelayed.value = !verifyUpToDate(tremUpdateTime.value, 8, 10000)
    isNiedDelayed.value = !verifyUpToDate(niedUpdateTime.value, 9, 10000)
    isKmaDelayed.value = !verifyUpToDate(kmaUpdateTime.value, 9, 10000)
}
const setMapHeight = (height) => {
    const mapElement = map.getContainer()
    mapElement.style.height = height
    requestMapUpdate()
}
let pendingMapUpdate = null
let mapUpdateScheduled = false
let mapUpdateFrame = null
const clearPendingFocus = () => {
    if(!pendingMapUpdate) return
    pendingMapUpdate.focus = false
    pendingMapUpdate.force = false
}
const flushMapUpdate = () => {
    mapUpdateFrame = null
    mapUpdateScheduled = false
    if(!map || isDisposed || document.visibilityState !== 'visible') return
    const update = pendingMapUpdate
    if(!update) return
    const needFocus = update.focus && isAutoZoom.value
    const deferFocus = needFocus && isMapZooming(map)
    if(!deferFocus) pendingMapUpdate = null
    // Update the viewport without shifting its contents; setView animates to the new target.
    map.invalidateSize({ pan: false })
    if(deferFocus) return
    if(needFocus) applyAutoView(update.force)
}
const requestMapUpdate = ({ focus = false, force = false, fromPolling = false } = {}) => {
    if(!map || isDisposed) return
    if(focus && !fromPolling) resetAutoZoomInterval()
    pendingMapUpdate ??= { focus: false, force: false }
    pendingMapUpdate.focus ||= focus
    pendingMapUpdate.force ||= focus && force
    if(mapUpdateScheduled || document.visibilityState !== 'visible') return
    mapUpdateScheduled = true
    // Finish Vue's menu, layout and layer updates before scheduling a single fit.
    nextTick(() => {
        if(isDisposed) return
        if(document.visibilityState !== 'visible') {
            mapUpdateScheduled = false
            return
        }
        mapUpdateFrame = requestAnimationFrame(flushMapUpdate)
    })
}
let largeZoomingTimer
let viewTask = null
const isSameView = (view, target) => {
    const err = 1 / 2 ** target.zoom
    return view.zoom === target.zoom &&
        Math.abs(view.center.lat - target.center.lat) < err &&
        Math.abs(view.center.lng - target.center.lng) < err
}
const clearViewTarget = () => {
    if(!viewTask) return
    clearTimeout(viewTask.endTimer)
    for(const [event, handler] of Object.entries(viewTask.handlers)) viewTask.map.off(event, handler)
    viewTask = null
}
const applyMapView = (center, zoom, animate) => {
    clearViewTarget()
    const task = { map, center: { lat: center.lat, lng: center.lng }, zoom, endTimer: null }
    const finish = () => { if(viewTask === task) clearViewTarget() }
    const cancelEnd = () => clearTimeout(task.endTimer)
    let zoomMoveEnd = false
    task.handlers = zoom !== map.getZoom() ? { zoomend: finish } : {
        // A stopped older pan emits moveend before the new pan's movestart.
        movestart: cancelEnd,
        // invalidateSize emits resize immediately after its moveend.
        resize: cancelEnd,
        zoomend: () => { zoomMoveEnd = true },
        moveend: () => {
            // An overlapping older zoom also emits moveend after zoomend.
            if(zoomMoveEnd) { zoomMoveEnd = false; return }
            cancelEnd()
            task.endTimer = setTimeout(finish, 0)
        },
    }
    viewTask = task
    for(const [event, handler] of Object.entries(task.handlers)) map.on(event, handler)
    try {
        map.setView(center, zoom, { animate })
        if(!animate) finish()
    }
    catch(error) {
        finish()
        throw error
    }
}
const collectViewFocusTargets = () => {
    const focusTargets = []
    const alwaysFocusTsunami = settingsStore.mainSettings.alwaysFocusTsunami
    let stableMode = false
    let hasOutsideEpicenter = false
    const addBounds = bounds => {
        if(bounds?.isValid()) focusTargets.push(bounds)
    }
    const addLayer = layer => {
        const target = getLayerViewTarget(layer)
        if(target) focusTargets.push(target)
    }
    const addEpicenter = latLng => {
        focusTargets.push(latLng)
        if(!hasOutsideEpicenter && !isInEqlistFocusRegion(latLng)) hasOutsideEpicenter = true
    }
    const addEqlists = events => {
        for(const event of events) {
            if(event.isValidHypo && event.hypoLatLng.every(Number.isFinite)) addEpicenter(L.latLng(event.hypoLatLng))
        }
    }
    const addActiveTsunamis = () => {
        if(!alwaysFocusTsunami) return
        if(statusStore.isActive.jmaTsunami) {
            addBounds(collectStrokedAreaBounds(jpTsunamiBaseMap, tsunamiBaseMapDefaultStroke))
        }
        if(statusStore.isActive.nmefcTsunami) {
            addBounds(collectStrokedAreaBounds(cnTsunamiBaseMap, tsunamiBaseMapDefaultStroke))
        }
    }
    const addEewsAndNetworks = () => {
        map.eachLayer(layer => {
            const isDetectionGrid = getGridNetworkRelation(layer.options.pane) &&
                layer.options.isGridCanvasLayer && layer.hasGrid?.()
            if(isDetectionGrid) stableMode = true
            if(layer.options.pane == 'eewMarkerPane' || isDetectionGrid) addLayer(layer)
        })
        for(const event of activeEewList) {
            if(event.sWaveFill && shouldIncludeEewSWaveBounds(event.eqMessage.source, statusStore.isActive)) {
                addLayer(event.sWaveFill)
            }
        }
    }

    switch(menuId.value) {
        case 'eqlists': {
            if(historyList.length > 0) {
                // 历史查看优先；没有有效目标时，由统一的默认视野处理。
                map.eachLayer(layer => {
                    if(layer.options.pane == 'historyMarkerPane') {
                        const latLng = getLayerViewTarget(layer)
                        if(latLng) addEpicenter(latLng)
                    }
                    else if(layer.options.pane?.includes('intReportStationPane')) {
                        addLayer(layer)
                    }
                })
                addBounds(collectFilledAreaBounds(eewBaseGroup, eewBaseMapDefaultFill))
            }
            else if(tempEqlists.value) {
                // 临时聚焦只选择指定来源，解除海啸时可使用该来源的完整底图。
                const source = tempEqlists.value
                if(source == 'jmaTsunami' || source == 'nmefcTsunami') {
                    const tsunamiMap = source == 'jmaTsunami' ? jpTsunamiBaseMap : cnTsunamiBaseMap
                    if(statusStore.isActive[source]) {
                        addBounds(collectStrokedAreaBounds(tsunamiMap, tsunamiBaseMapDefaultStroke))
                    }
                    if(focusTargets.length == 0 && statusStore.tsunamiMessage[source].status === 0) {
                        addLayer(tsunamiMap)
                    }
                }
                else {
                    const events = activeEqlistList.value.filter(event => event.eqMessage.source == source)
                    if(events.length > 0) {
                        addEqlists(events)
                        addBounds(collectFilledAreaBounds(eewBaseGroup, eewBaseMapDefaultFill))
                    }
                }
            }
            else if(activeEqlistList.value.length > 0 ||
                (alwaysFocusTsunami && (statusStore.isActive.jmaTsunami || statusStore.isActive.nmefcTsunami))) {
                if(activeEqlistList.value.length > 0) {
                    addEqlists(activeEqlistList.value)
                    addBounds(collectFilledAreaBounds(eewBaseGroup, eewBaseMapDefaultFill))
                }
                addActiveTsunamis()
            }
            else {
                // 没有活跃地震且不聚焦海啸时，优先选择指定地域内的震中和烈度区域。
                const outsideTargets = []
                map.eachLayer(layer => {
                    if(layer.options.pane != 'eqlistMarkerPane' || !layer.getLatLng) return
                    const latLng = getLayerViewTarget(layer)
                    if(!latLng) return
                    if(isInEqlistFocusRegion(latLng)) {
                        focusTargets.push(latLng)
                    }
                    else {
                        outsideTargets.push(latLng)
                    }
                })
                addBounds(collectFilledAreaBounds(eewBaseGroup, eewBaseMapDefaultFill))
                if(focusTargets.length == 0 && outsideTargets.length > 0) {
                    focusTargets.push(...outsideTargets)
                    hasOutsideEpicenter = true
                }
            }
            break
        }
        case 'eews':
            addEewsAndNetworks()
            break
        case 'main':
        case 'settings':
            addEewsAndNetworks()
            if(focusTargets.length == 0) {
                addEqlists(activeEqlistList.value)
                addActiveTsunamis()
            }
            break
    }
    return { focusTargets, stableMode, maxZoom: hasOutsideEpicenter ? 6 : 8 }
}
const getVisibleMapSize = () => {
    const size = map.getSize()
    return {
        x: Math.max(0, size.x - (isDrawerOpen.value ? drawerWidth : 0)),
        y: size.y,
    }
}
const getVisibleMapBounds = () => {
    if(!isDrawerOpen.value) return map.getBounds()
    const size = getVisibleMapSize()
    return L.latLngBounds(
        map.containerPointToLatLng([0, size.y]),
        map.containerPointToLatLng([size.x, 0]),
    )
}
const applyAutoView = (force = false) => {
    if(!map || isDisposed) return
    if(document.visibilityState === 'visible') {
        const { focusTargets, stableMode, maxZoom } = collectViewFocusTargets()
        const bounds = L.latLngBounds([])
        for(const target of focusTargets) bounds.extend(target)
        let targetCenter, targetZoom
        //应用bounds
        if(bounds.isValid()){
            const target = map._getBoundsCenterZoom(bounds, {
                paddingTopLeft: [50, 50],
                paddingBottomRight: [50 + (isDrawerOpen.value ? drawerWidth : 0), 50],
                maxZoom,
            })
            targetCenter = target.center
            targetZoom = target.zoom
        }
        //默认视野
        else{
            let centerArr
            if(isValidViewLatLng.value){
                centerArr = viewLatLng.value
            }
            else if(isValidUserLatLng.value){
                centerArr = userLatLng.value
            }
            else{
                centerArr = defaultLatLng
            }
            const [lat, lng] = centerArr
            targetCenter = { lat, lng }
            targetZoom = settingsStore.mainSettings.defaultZoom
            if(isDrawerOpen.value) {
                const point = map.project(targetCenter, targetZoom).add([drawerWidth / 2, 0])
                targetCenter = map.unproject(point, targetZoom)
            }
        }
        const currCenter = map.getCenter()
        const currZoom = map.getZoom()
        const isMoving = map._animatingZoom || !!map._panAnim?._inProgress
        if(!isMoving && !force && stableMode && currZoom == targetZoom && getVisibleMapBounds().contains(bounds))
            return
        const target = { center: targetCenter, zoom: targetZoom }
        if(viewTask && isSameView(viewTask, target)) return
        if(!isMoving && isSameView({ center: currCenter, zoom: currZoom }, target)) return
        if(Math.abs(currZoom - targetZoom) > map.options.zoomAnimationThreshold) {
            clearTimeout(largeZoomingTimer)
            if(map.hasLayer(eewBaseGroup)) map.removeLayer(eewBaseGroup)
            if(map.hasLayer(tsunamiBaseGroup)) map.removeLayer(tsunamiBaseGroup)
            map.once('moveend', () => {
                largeZoomingTimer = setTimeout(() => {
                    if(map && eewBaseGroup && !map.hasLayer(eewBaseGroup)) eewBaseGroup.addTo(map)
                    if(map && tsunamiBaseGroup && !map.hasLayer(tsunamiBaseGroup)) tsunamiBaseGroup.addTo(map)
                }, 0);
            })
            applyMapView(targetCenter, targetZoom, false)
        }
        else {
            applyMapView(targetCenter, targetZoom, true)
        }
    }
}
const setView = (force = false) => requestMapUpdate({ focus: true, force })
provide('setView', setView)
provide('getVisibleMapSize', getVisibleMapSize)
provide('isDrawerOpen', isDrawerOpen)
const loadBaseMap = (topojson, pane, isBaseMap = true, style = {
        color: '#ccc',
        fillColor: '#393939',
        fillOpacity: 1,
        weight: 1,
        fill: true
    }, target = map)=>{
    if(Object.keys(topojson).length != 0){
        try {
            if(isBaseMap && !settingsStore.advancedSettings.useClassicMapLoader) {
                const geojson = feature(topojson, topojson.objects.region)
                const vectorGrid = L.vectorGrid.slicer(geojson, {
                    pane,
                    rendererFactory: L.canvas.tile,
                    vectorTileLayerStyles: {
                        sliced: style
                    },
                    interactive: false
                });
                vectorGrid.addTo(target);
                return vectorGrid;
            }
            else {
                const factor = isBaseMap ? 0 : settingsStore.mainSettings.mapSimplifyFactor
                const simplified = simplifyTopoJson(topojson, factor)
                const geojson = feature(simplified, simplified.objects.region)
                const baseMap = L.geoJson(geojson, {
                    pane,
                    renderer: settingsStore.mainSettings.useCanvasRenderer && renderers[pane],
                    style,
                    interactive: settingsStore.mainSettings.placeNameOnHover && !settingsStore.mainSettings.useCanvasRenderer,
                    onEachFeature: settingsStore.mainSettings.placeNameOnHover && !settingsStore.mainSettings.useCanvasRenderer && onEachFeature
                })
                baseMap.addTo(target)
                return baseMap
            }
        } catch (e) {
            console.log(e);
        }
    }
}
const onEachFeature = (feature, layer)=>{
    layer.bindTooltip(feature.properties.name, {
        permanent: false,
        direction: 'top'
    })
}
let autoZoomInterval
const resetAutoZoomInterval = () => {
    clearInterval(autoZoomInterval)
    autoZoomInterval = null
    if(isDisposed || !isAutoZoom.value) return
    autoZoomInterval = setInterval(() => {
        requestMapUpdate({ focus: true, fromPolling: true })
    }, 1000)
}
watch(isAutoZoom, (newVal)=>{
    resetAutoZoomInterval()
    if(!newVal) clearPendingFocus()
}, { immediate: true })
const jmaWarnArea = computed(()=>{
    const jmaWarnArea = {}
    if(menuId.value != 'eqlists') {
        const jmaEewList = activeEewList.filter(event=>event.eqMessage.source == 'jmaEew' && !event.eqMessage.isCanceled)
        jmaEewList.forEach(event=>{
            const warnArea = JSON.parse(event.eqMessage.warnArea)
            warnArea.forEach(item=>{
                if(!jmaWarnArea[item.name] || getShindoRank(item.intensity) > getShindoRank(jmaWarnArea[item.name].intensity)){
                    jmaWarnArea[item.name] = item
                }
            })
        })
        if(settingsStore.advancedSettings.forceCalcInt) {
            for(let id in jmaSeisIntLoc) {
                for(let eew of jpEewInfoList.value) {
                    const { magnitude, calcDepth, lat, lng } = eew
                    const intensity = calcJmaShindoLevel(magnitude, calcDepth, lat, lng, jmaSeisIntLoc[id], false)
                    if(getShindoRank(intensity) < 1) continue
                    const name = jmaSeisIntLoc[id].sect
                    const className = setClassName(intensity, true)
                    if(!jmaWarnArea[name] || getShindoRank(intensity) > getShindoRank(jmaWarnArea[name].intensity)) {
                        jmaWarnArea[name] = {
                            name,
                            intensity,
                            className
                        }
                    }
                }
            }
        }
    }
    else {
        if(historyList.length > 0) {
            for(const [code, area] of Object.entries(mergeJmaHistoryAreas(historyList))) {
                jmaWarnArea[code] = { ...area, className: setClassName(area.intensity, true) }
            }
            return jmaWarnArea
        }
        const jmaEqlistEvent = activeEqlistList.value.length > 0
        ? tempEqlists.value.endsWith('Eqlist')
        ? tempEqlists.value == 'jmaEqlist'
        ? activeEqlistList.value.find(event => event.eqMessage.source == 'jmaEqlist')
        : null
        : activeEqlistList.value.find(event => event.eqMessage.source == 'jmaEqlist')
        : eqlistList.find(event => event.eqMessage.source == 'jmaEqlist')
        if(!jmaEqlistEvent) return {}
        if(settingsStore.mainSettings.eqlistsDisplayMode == 1 && !jmaEqlistEvent.isLatest && !jmaEqlistEvent.isActive) return {}
        const warnArea = JSON.parse(jmaEqlistEvent.eqMessage.warnArea)
        warnArea.forEach(point => {
            const { name, intensity } = point
            if(!name) return
            if(!jmaWarnArea[name] || getShindoRank(intensity) > getShindoRank(jmaWarnArea[name].intensity)) {
                jmaWarnArea[name] = point
            }
        })
    }
    return jmaWarnArea
})
const csisList = ref([])
const shindoList = computed(() => {
    const shindoList = {}
    for(let name in jmaWarnArea.value) {
        const intensity = formatShindo(jmaWarnArea.value[name].intensity)
        if(!(intensity in shindoList)) shindoList[intensity] = []
        shindoList[intensity].push(name)
    }
    const newShindoList = []
    const order = ['7', '6+', '6-', '5+', '5-', '4', '3', '2', '1']
    for(let int of order) {
        shindoList[int]?.sort((a, b) =>
            (jmaAreaOrder[a] ?? Number.MAX_SAFE_INTEGER) - (jmaAreaOrder[b] ?? Number.MAX_SAFE_INTEGER)
        )
        shindoList[int]?.forEach(name => {
            newShindoList.push({
                name: jmaWarnArea.value[name].name || name,
                intensity: int,
                className: setClassName(int, true)
            })
        })
    }
    return newShindoList
})
const displayIntensityLists = computed(() => selectIntensityDisplayLists(csisList.value, shindoList.value, classNameArray))
const jpEewInfoList = computed(()=>{
    const jpEewList = activeEewList.filter(event=>!(event.eqMessage.isCanceled || event.eqMessage.isAssumption) && Number.isFinite(event.eqMessage.magnitude))
    const jpEewInfoList = jpEewList.map(event=>{
        const { magnitude, calcDepth, lat, lng } = event.eqMessage
        return { magnitude, calcDepth, lat, lng }
    })
    return jpEewInfoList
})
const eewInfoList = computed(()=>{
    const eewList = menuId.value == 'eqlists'
        ? historyList.length > 0
        ? historyList.filter(event => event.hypoMarker && !event.eqMessage.isCanceled)
        : activeEqlistList.value.length > 0
        ? tempEqlists.value.endsWith('Eqlist')
        ? activeEqlistList.value.filter(event=>event.eqMessage.source == tempEqlists.value && event.hypoMarker && !event.eqMessage.isCanceled)
        : activeEqlistList.value.filter(event=>event.hypoMarker && !event.eqMessage.isCanceled)
        : eqlistList.filter(event=>event.hypoMarker && !event.eqMessage.isCanceled)
        : activeEewList.filter(event=>!(event.eqMessage.isCanceled || event.eqMessage.isAssumption))
    const eewInfoList = eewList.filter(event => Number.isFinite(event.eqMessage.magnitude)).map(event=>{
        const { magnitude, calcDepth, lat, lng } = event.eqMessage
        return { magnitude, calcDepth, lat, lng }
    })
    return eewInfoList
})
onBeforeUnmount(()=>{
    isDisposed = true
    clearHistoryList()
    if(statusStore.historyList === historyList) statusStore.historyList = null
    destroyMapZoom(map)
    if(mapUpdateFrame !== null) cancelAnimationFrame(mapUpdateFrame)
    mapUpdateFrame = null
    mapUpdateScheduled = false
    pendingMapUpdate = null
    clearViewTarget()
    clearInterval(mainInterval)
    clearInterval(terminatorInterval)
    clearInterval(autoZoomInterval)
    clearTimeout(terminatorUpdateTimer)
    clearTimeout(mapLoadMessageTimer)
    clearTimeout(mapLoadRetryTimer)
    clearTimeout(autoZoomTimer)
    clearTimeout(tempEqlistsTimer)
    clearTimeout(largeZoomingTimer)
    mapLoadWatchStops.forEach(stop => stop())
    mapLoadWatchStops.clear()
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    document.removeEventListener('keydown', handleKeydown)
    activeEewList.length = 0
    eqlistList.length = 0
})
onUnmounted(() => {
    const mapToRemove = map
    mapToRemove?.remove()
    if(toRaw(statusStore.map) === mapToRemove) statusStore.map = null
    map = null
})
</script>

<style lang="scss" scoped>
.outer{
    width: 100%;
    height: 100%;
    .container{
        --drawer-offset: 0px;
        --drawer-duration: 300ms;
        --drawer-easing: cubic-bezier(0.22, 1, 0.36, 1);
        width: 100%;
        height: 100%;
        position: relative;
        overflow: hidden;
        &.drawer-open{
            --drawer-offset: var(--drawer-width);
            > .drawer{
                visibility: visible;
                pointer-events: auto;
                transition-delay: 0s;
            }
        }
        .mapContainer{
            height: 100%;
            position: relative;
            background-color: var(--map-background);
            #mainMap{
                width: 100%;
                height: 100%;
                *{
                    cursor: default;
                }
            }
            .leaflet-container{
                background-color: var(--map-background);
            }
            .leaflet-grab{
                cursor: default;
            }
            .eewList{
                display: flex;
                flex-direction: column;
                position: absolute;
                top: 0;
                left: 0;
                z-index: 500;   // >=400才会显示在地图上方？
                pointer-events: none;
                .event{
                    display: flex;
                }
                .eew{
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    margin: 5px 0 0 5px;
                    border-radius: 12px;
                    overflow: hidden;
                    box-shadow: 0 0 10px 2px #0000003f;
                    user-select: none;
                    .bar{
                        width: 100%;
                        height: 30px;
                        border-bottom: #00000020 1px solid;
                        display: flex;
                        justify-content: space-between;
                        align-items: center;
                        font-size: 18px;
                        font-weight: 700;
                        padding: 0 0.25em;
                        div{
                            display: flex;
                            justify-content: center;
                            align-items: center;
                        }
                    }
                    .shindo-bar{
                        width: 100px;
                        height: 30px;
                        border-bottom: #00000020 1px solid;
                        display: flex;
                        justify-content: center;
                        align-items: center;
                        font-size: 18px;
                        font-weight: 700;
                    }
                    .info{
                        height: 100px;
                        display: flex;
                        gap: 10px;
                        align-items: center;
                        background-color: #ffffff9f;
                        backdrop-filter: blur(1px);
                        pointer-events: auto;
                        position: relative;
                        * {
                            z-index: 1;
                        }
                        .background {
                            position: absolute;
                            width: 100%;
                            height: 100%;
                            z-index: 0;
                            opacity: 0.2;
                        }
                        .intensity{
                            width: 100px;
                            height: 100%;
                            display: flex;
                            flex-direction: column;
                            justify-content: center;
                            align-items: center;
                            position: relative;
                            pointer-events: none;
                            .intensity-title{
                                height: 20px;
                                font-size: 16px;
                                line-height: 1;
                                position: absolute;
                                top: 2px;
                                display: flex;
                                justify-content: center;
                                align-items: center;
                            }
                            .shindo,.csis{
                                height: 80px;
                                text-align: center;
                                letter-spacing: -5px;
                                padding-right: 5px;
                                position: absolute;
                                bottom: 8px;
                            }
                            .shindo{
                                font-size: 55px;
                            }
                            .shindo::first-letter{
                                font-size: 80px;
                                vertical-align: top;
                            }
                            .csis{
                                font-size: 80px;
                            }
                        }
                        .right{
                            width: 305px;
                            height: 100%;
                            display: flex;
                            flex-direction: column;
                            justify-content: space-evenly;
                            line-height: 1;
                            vertical-align: middle;
                            padding-top: 4px;
                            .location{
                                width: 100%;
                                font-size: 28px;
                            }
                            .time{
                                width: 100%;
                                font-size: 24px;
                                white-space: nowrap;
                                text-overflow: ellipsis;
                                overflow: hidden;
                            }
                            .bottom{
                                width: 100%;
                                display: flex;
                                align-items: center;
                                gap: 15px;
                                overflow: hidden;
                                white-space: nowrap;
                                .magnitude{
                                    font-size: 24px;
                                }
                                .depth{
                                    font-size: 22px;
                                }
                                .type {
                                    margin-left: auto;
                                    margin-right: 4px;
                                    font-size: 16px;
                                    color: #7f7f7f;
                                    align-self: flex-end;
                                }
                            }
                        }
                        .eew-buttons {
                            width: 100%;
                            height: 100%;
                            position: absolute;
                            background-color: #ffffff9f;
                            backdrop-filter: blur(1px);
                            display: flex;
                            justify-content: space-evenly;
                            align-items: center;
                            z-index: 2;
                            .eew-button {
                                width: 88px;
                                height: 36px;
                            }
                        }
                    }
                    .tsunami-info {
                        position: relative;
                        width: 415px;
                        height: 100px;
                        padding: 1px 0;
                        display: grid;
                        grid-template-columns: 90px max-content;
                        column-gap: 50px;
                        justify-content: center;
                        align-content: space-evenly;
                        align-items: center;
                        background-color: #ffffff9f;
                        backdrop-filter: blur(1px);
                        * {
                            z-index: 1;
                        }
                        .background {
                            position: absolute;
                            inset: 0;
                            width: 100%;
                            height: 100%;
                            z-index: 0;
                            opacity: 0.2;
                        }
                        .legend {
                            width: 90px;
                            height: 5px;
                            justify-self: end;
                        }
                        .text {
                            justify-self: start;
                            text-align: left;
                            font-size: 18px;
                        }
                        &.four-legends {
                            grid-template-columns: 44px max-content 44px max-content;
                            column-gap: 12px;
                            padding: 1px 14px;
                            .legend {
                                width: 44px;
                            }
                            .text {
                                white-space: nowrap;
                            }
                        }
                        .tsunami-blue {
                            background-color: var(--tsunami-blue);
                        }
                        .tsunami-purple {
                            background-color: var(--tsunami-purple);
                        }
                        .tsunami-red {
                            background-color: var(--tsunami-red);
                        }
                        .tsunami-yellow {
                            background-color: var(--tsunami-yellow);
                        }
                    }
                }
                .countdown .shindo-bar{
                    pointer-events: auto;
                    position: relative;
                    overflow: hidden;
                    white-space: nowrap;
                    &.wave-progress {
                        background-color: var(--gray);
                    }
                    .wave-fill {
                        position: absolute;
                        left: 0;
                        top: 0;
                        height: 100%;
                        pointer-events: none;
                    }
                    .p-wave-fill {
                        width: var(--p-progress);
                        background-color: var(--blue);
                    }
                    .s-wave-fill {
                        width: var(--s-progress);
                        background-color: var(--red);
                    }
                    .countdown-text {
                        position: relative;
                    }
                    .countdown-text-track {
                        position: absolute;
                        inset: 0;
                        box-sizing: border-box;
                        padding: 0 2px;
                        display: flex;
                        justify-content: center;
                        align-items: center;
                        color: #000000;
                        pointer-events: none;
                    }
                    .countdown-text-overlay {
                        color: #ffffff;
                        clip-path: inset(0 calc(100% - var(--s-progress)) 0 0);
                    }
                }
                .realtime{
                    width: 100px;
                }
            }
            .left-bottom{
                display: flex;
                flex-direction: column;
                position: absolute;
                bottom: 0;
                left: 0;
                z-index: 499;
                font-size: 18px;
                color: #ffffff;
                pointer-events: none;
                user-select: none;
                .legend{
                    width: 90px;
                    font-size: 16px;
                    display: flex;
                    flex-direction: column-reverse;
                    justify-content: flex-start;
                    padding: 5px 0px;
                    border-radius: 10px;
                    overflow: hidden;
                    box-shadow: inset 0 0 10px #ffffff3f, 0 0 10px #0000003f;
                    backdrop-filter: blur(1px);
                    .align-right{
                        text-align: right;
                        padding-right: 2px;
                    }
                    .align-left{
                        text-align: left;
                        padding-left: 2px;
                    }
                    .color{
                        height: 20px;
                    }
                    .single-legend{
                        display: grid;
                        grid-template-columns: 1fr 0.15fr 1fr;
                        justify-content: center;
                        align-items: center;
                        div{
                            line-height: 1em;
                        }
                    }
                    .legend-title{
                        width: 100%;
                        display: flex;
                        justify-content: center;
                        font-size: 18px;
                        margin-bottom: 5px;
                    }
                }
                .ws-status{
                    display: flex;
                    align-items: center;
                    column-gap: 0.5em;
                    margin-top: 0.25rem;
                    .s0{
                        color: yellow;
                    }
                    .s1{
                        color: green;
                    }
                    .incomplete{
                        color: deepskyblue;
                    }
                    .s2,.s3{
                        color: red;
                    }
                    .s4{
                        color: white;
                    }
                }
                .update-time{
                    pointer-events: auto;
                    cursor: default;
                }
                .delayed{
                    color: red;
                }
                .replay{
                    color: yellow;
                }
            }
            .int-list{
                position: relative;
                z-index: 599;
                display: flex;
                flex-direction: column;
                justify-content: center;
                gap: 10px;
                user-select: none;
                pointer-events: none;
                .csis-list,.shindo-list{
                    display: flex;
                    flex-direction: column;
                    gap: 2px;
                    overflow: hidden;
                    padding: 5px;
                    border-radius: 10px;
                    box-shadow: inset 0 0 10px #ffffff3f, 0 0 10px #0000003f;
                    backdrop-filter: blur(1px);
                    .row{
                        display: flex;
                        justify-content: space-between;
                        gap: 3px;
                        align-items: center;
                        .name{
                            color: #ffffff;
                            width: 100px;
                            line-height: 1em;
                        }
                        .int{
                            width: 22px;
                            height: 22px;
                            border-radius: 5px;
                            display: flex;
                            justify-content: center;
                            align-items: center;
                            pointer-events: none;
                            user-select: none;
                            .csis {
                                font-size: 16px;
                            }
                            .shindo {
                                font-size: 11px;
                                letter-spacing: -1px;
                                padding-right: 1px;
                            }
                            .shindo::first-letter {
                                font-size: 16px;
                                vertical-align: top;
                            }
                        }
                    }
                }
            }
            .bottom-right-panels{
                position: absolute;
                right: 1px;
                bottom: 44px;
                z-index: 599;
                display: flex;
                align-items: flex-end;
                gap: 4px;
                transform: translateX(calc(0px - var(--drawer-offset)));
                transition: transform var(--drawer-duration) var(--drawer-easing);
            }
            .hypocenter-graphs{
                position: relative;
                z-index: 601;
                display: flex;
                flex-direction: row;
                gap: 1px;
                pointer-events: none;
            }
            .bottom-right{
                position: absolute;
                right: 1px;
                bottom: 1px;
                z-index: 600;
                display: flex;
                align-items: center;
                gap: 0.25rem;
                .mocking{
                    font-size: 24px;
                    color: yellow;
                }
                .mock-1{
                    opacity: 1;
                }
                .mock-0{
                    opacity: 0;
                }
                .home{
                    border-radius: 8px;
                    overflow: hidden;
                    width: 32px;
                    height: 32px;
                    padding: 0;
                }
            }
            .menu{
                position: absolute;
                right: 1px;
                top: 1px;
                z-index: 600;
                border-radius: 10px 0 0 10px;
                overflow: hidden;
                background-color: #ffffff9f;
                backdrop-filter: blur(4px);
            }
            .menu, .bottom-right, .bottom-right-panels{
                transform: translateX(calc(0px - var(--drawer-offset)));
                transition: transform var(--drawer-duration) var(--drawer-easing);
            }
        }
        .drawer{
            position: absolute;
            top: 0;
            right: 0;
            height: 100%;
            width: var(--drawer-width);
            overflow: auto;
            z-index: 601;
            background-color: #fff;
            transform: translateX(calc(var(--drawer-width) - var(--drawer-offset)));
            visibility: hidden;
            pointer-events: none;
            transition: transform var(--drawer-duration) var(--drawer-easing), visibility 0s linear var(--drawer-duration);
        }
        
        .dialog-fade-enter-active {
            transition: all 0.5s ease-out;
        }
        .dialog-fade-leave-active {
            transition: all 0.75s ease-out;
        }

        .dialog-fade-enter-from,
        .dialog-fade-leave-to {
            opacity: 0;
            transform: scale(0.7);
        }

        .dialog-fade-enter-to,
        .dialog-fade-leave-from {
            opacity: 1;
            transform: scale(1);
        }

        .statusContainer {
            z-index: 10000;
            position: fixed;
            inset: 0;
            width: 100%;
            height: 100%;
            display: flex;
            justify-content: center;
            align-items: center;
        }
        .roman.scale-9{
            transform: scaleX(0.9);
        }
        .roman.scale-75{
            transform: scaleX(0.75);
        }
    }
}
</style>
