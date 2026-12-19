const { sso } = require('../../utils/sso');

Page({
  data: {
    loading: true,
    loggedIn: false,
    user: null,
    // 未注册 / 未授权时用于 web-view 引导
    guideUrl: '',
    editing: false,
    form: { username: '', displayName: '' },
    toast: '',
  },

  async onLoad() {
    await this.bootstrap();
  },

  /** 冷启动：已有令牌则直接拉资料，否则发起微信登录。 */
  async bootstrap() {
    this.setData({ loading: true });
    try {
      if (await sso.isAuthenticated()) {
        const user = await sso.getProfile();
        this.applyUser(user);
        return;
      }
      await this.doLogin();
    } catch (err) {
      this.toast(err.message || '登录失败');
      this.setData({ loading: false });
    }
  },

  /** 调用 wx.login + SSO 换取登录态，并处理三态。 */
  async doLogin(options = {}) {
    const result = await sso.login(options);

    if (result.status === 'authorized') {
      this.applyUser(result.user);
      if (result.phoneBindError) this.toast(result.phoneBindError);
      return;
    }

    // 未注册 / 未授权：用 web-view 打开 SSO 引导页，用户完成后回到小程序重试。
    this.setData({
      loading: false,
      loggedIn: false,
      guideUrl: result.status === 'unregistered' ? result.bindUrl : result.consentUrl,
    });
  },

  applyUser(user) {
    this.setData({
      loading: false,
      loggedIn: true,
      guideUrl: '',
      user,
      form: { username: user.username || '', displayName: user.display_name || '' },
    });
  },

  /** web-view 引导页关闭后重新尝试登录。 */
  async onGuideBack() {
    this.setData({ guideUrl: '' });
    await this.doLogin();
  },

  /* ------------------------- 资料修改 ------------------------- */

  onEdit() {
    this.setData({ editing: true });
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [`form.${field}`]: e.detail.value });
  },

  async onSaveProfile() {
    const { username, displayName } = this.data.form;
    wx.showLoading({ title: '保存中' });
    try {
      const user = await sso.updateProfile({ username, displayName });
      this.applyUser(user);
      this.setData({ editing: false });
      this.toast('资料已更新');
    } catch (err) {
      // 后端会返回可直接展示的中文原因，例如「用户名每 30 天只能修改一次，还需等待 12 天」
      this.toast(err.message || '保存失败');
    } finally {
      wx.hideLoading();
    }
  },

  /* ------------------------- 头像上传 ------------------------- */

  async onChangeAvatar() {
    try {
      const picked = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sizeType: ['compressed'],
      });
      const filePath = picked.tempFiles[0].tempFilePath;
      wx.showLoading({ title: '上传中' });
      const res = await sso.uploadAvatar(filePath);
      const user = await sso.getProfile();
      this.applyUser({ ...user, avatar_url: res.avatar_url });
      this.toast('头像已更新');
    } catch (err) {
      this.toast(err.message || '头像上传失败');
    } finally {
      wx.hideLoading();
    }
  },

  /* --------------------- 微信手机号快捷绑定 --------------------- */

  /**
   * <button open-type="getPhoneNumber" bindgetphonenumber="onGetPhoneNumber">
   * 用户点击授权后，微信在 e.detail.code 中下发一次性动态凭证（5 分钟有效、只能用一次）。
   */
  async onGetPhoneNumber(e) {
    const code = e.detail && e.detail.code;
    if (!code) {
      this.toast('未获得手机号授权');
      return;
    }
    wx.showLoading({ title: '绑定中' });
    try {
      const res = await sso.bindPhone(code);
      this.applyUser({ ...this.data.user, phone: res.phone, phone_verified: res.phoneVerified });
      this.toast('手机号绑定成功');
    } catch (err) {
      this.toast(err.message || '绑定失败');
    } finally {
      wx.hideLoading();
    }
  },

  /* --------------------------- 登出 --------------------------- */

  async onLogout() {
    await sso.logout();
    this.setData({ loggedIn: false, user: null });
    this.toast('已退出登录');
  },

  toast(message) {
    this.setData({ toast: message });
    wx.showToast({ title: String(message).slice(0, 20), icon: 'none' });
  },
});
