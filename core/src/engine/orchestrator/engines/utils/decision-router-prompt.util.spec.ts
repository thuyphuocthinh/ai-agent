import { EMessageRole } from '@agent/core/constants';
import { buildDecisionRouterPrompt } from './decision-router-prompt.util';

describe('buildDecisionRouterPrompt', () => {
  it('ghép đầy đủ prompt hiện tại, tối đa 3 lượt lịch sử gần nhất, workflows và agents', () => {
    const prompt = buildDecisionRouterPrompt({
      prompt: 'Kiểm tra đơn #ORD-123 và hoàn tiền cho khách',
      history: [
        { role: EMessageRole.USER, text: 'lượt 1 rất cũ' },
        { role: EMessageRole.MODEL, text: 'lượt 2' },
        { role: EMessageRole.USER, text: 'lượt 3' },
        { role: EMessageRole.MODEL, text: 'lượt 4 gần nhất' },
      ],
      workflows: [
        {
          id: 'order-refund',
          name: 'Order Refund',
          description: 'Quy trình hoàn tiền đơn hàng E-commerce',
        },
        {
          id: 'no-desc',
          name: 'No Desc',
        },
      ],
      agents: [
        {
          provider: 'ecom_customer',
          label: 'Ecom Customer',
          description: 'Hỗ trợ giỏ hàng và tra cứu đơn',
        },
      ],
    });

    expect(prompt).toContain('[YÊU CẦU HIỆN TẠI]');
    expect(prompt).toContain('Kiểm tra đơn #ORD-123');
    expect(prompt).toContain('[LỊCH SỬ GẦN ĐÂY]');
    expect(prompt).not.toContain('lượt 1 rất cũ');
    expect(prompt).toContain('model: lượt 2');
    expect(prompt).toContain('user: lượt 3');
    expect(prompt).toContain('model: lượt 4 gần nhất');
    expect(prompt).toContain(
      '- order-refund (Order Refund): Quy trình hoàn tiền đơn hàng E-commerce',
    );
    expect(prompt).toContain('- no-desc (No Desc): Không có mô tả');
    expect(prompt).toContain(
      '- ecom_customer (Ecom Customer): Hỗ trợ giỏ hàng và tra cứu đơn',
    );
  });

  it('bỏ qua mục lịch sử khi rỗng và hiển thị nhãn rỗng cho workflows/agents', () => {
    const prompt = buildDecisionRouterPrompt({
      prompt: 'Xin chào',
      history: [],
      workflows: [],
      agents: [],
    });

    expect(prompt).not.toContain('[LỊCH SỬ GẦN ĐÂY]');
    expect(prompt).toContain('(Không có workflow khả dụng)');
    expect(prompt).toContain('(Không có agent ngoài)');
  });

  it('cắt ngắn prompt quá 1500 ký tự và từng lượt lịch sử quá 240 ký tự', () => {
    const prompt = buildDecisionRouterPrompt({
      prompt: 'A'.repeat(2000),
      history: [{ role: EMessageRole.USER, text: 'B'.repeat(400) }],
      workflows: [],
      agents: [],
    });

    expect(prompt).toContain('A'.repeat(1500));
    expect(prompt).not.toContain('A'.repeat(1501));
    expect(prompt).toContain(`user: ${'B'.repeat(240)}`);
    expect(prompt).not.toContain('B'.repeat(241));
  });
});
